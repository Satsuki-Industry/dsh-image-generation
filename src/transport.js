import { BlockList, isIP } from 'node:net'
import { lookup } from 'node:dns/promises'
import { get } from 'node:https'
import { setTimeout as wait } from 'node:timers/promises'
import { decodeGeneratedImage, MAX_GENERATED_IMAGE_BYTES as MAX, sniffImageMediaType } from './image-api.js'

// Never forward credentials, follow redirects or re-resolve a CDN host after validating it.
const blocked = new BlockList()
for (const [ip,bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]]) blocked.addSubnet(ip,bits)
const global6 = new BlockList()
global6.addSubnet('2000::',3,'ipv6')
for (const [ip,bits] of [['2001::',23],['2001:db8::',32],['2002::',16]]) blocked.addSubnet(ip,bits,'ipv6')
export function publicIP(ip) {
  if (isIP(ip) === 4) return !blocked.check(ip)
  return isIP(ip) === 6 && global6.check(ip,'ipv6') && !blocked.check(ip,'ipv6')
}

async function collect(stream, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > limit) throw new Error('Response exceeds size limit')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function download(url, signal) {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) throw new Error('Expected public HTTPS image URL on port 443')
  const addr = await lookup(url.hostname.replace(/^\[|\]$/g,''))
  if (!publicIP(addr.address)) throw new Error('Non-public image URL refused')
  signal.throwIfAborted()
  const stream = await new Promise((resolve,reject) => {
    get(url, { agent:false, signal, family:addr.family, autoSelectFamily:false,
      lookup: (_host,_opts,cb) => cb(null,addr.address,addr.family) }, resolve).on('error',reject)
  })
  if (stream.statusCode !== 200) {
    stream.destroy()
    throw new Error(`Image download HTTP ${stream.statusCode}; redirects disabled`)
  }
  const bytes = await collect(stream, MAX)
  const mediaType = sniffImageMediaType(bytes)
  if (!mediaType) throw new Error('Invalid image download')
  return { bytes, mediaType }
}

export function makeIO(p, apiKey, signal, fetchImpl = globalThis.fetch) {
  async function jsonRequest(url, init = {}) {
    const response = await fetchImpl(url, { ...init, signal:init.signal ?? signal, redirect:'error' })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error(`${p.id}: HTTP ${response.status} (${response.status===401?'check API key':response.status===429?'check rate or quota':'check endpoint and model parameters'})`)
    }
    if (!response.body) return null
    const data = await collect(response.body, 46*1024*1024)
    if (!data.length) return null
    try { return JSON.parse(data.toString('utf8')) } catch { throw new Error(`${p.id}: invalid JSON response`) }
  }
  return {
    apiKey, signal,
    wait: ms => wait(ms,undefined,{signal}),
    json(path,init) {
      if (typeof path !== 'string' || /^(?:[a-z]+:|\/\/)|[\\#\r\n]/i.test(path)) throw new Error('Relative API path required')
      const url = new URL(`${p.baseURL}/${path.replace(/^\//,'')}`)
      const base = new URL(`${p.baseURL}/`)
      if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) throw new Error('API path outside configured root')
      return jsonRequest(url,init)
    },
    falModels: query => jsonRequest('https://api.fal.ai/v1/models?'+query.replace(/^\?/,'')),
    async image(value) {
      if (typeof value !== 'string') throw new Error('Expected one encoded image or URL')
      if (/^https?:/i.test(value)) return download(new URL(value),signal)
      return decodeGeneratedImage(value.replace(/^data:image\/(?:png|jpeg|webp|gif);base64,/i,''))
    },
  }
}
