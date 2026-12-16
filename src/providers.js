import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { DEFAULTS } from './config.js'
import { generateCustom, validateCustom, validateExtra } from './custom.js'
import { discoverNative, generateNative } from './native.js'
import { extractImageModels } from './model-catalog.js'
import { requestImages } from './image-api.js'
import { makeIO } from './transport.js'

// A linked desktop plugin does not have its own copy of the host schema runtime.
function hostSchema() {
  const anchor = process.env.DSH_INSTALL_DIR || (process.resourcesPath && join(process.resourcesPath,'app.asar','dsh'))
  if (!anchor) return undefined
  let z
  try { z = createRequire(join(anchor,'package.json'))('@deepseek-ai/schemastery') }
  catch (error) { if (process.versions.electron) throw error; return undefined }
  return z.object({
    baseURL:z.string().default(DEFAULTS.baseURL), apiKeyEnv:z.string().default(DEFAULTS.apiKeyEnv),
    model:z.string().default(DEFAULTS.model), saveDirectory:z.string().default(DEFAULTS.saveDirectory),
    timeoutMs:z.number().step(1).min(1000).max(3600000).default(DEFAULTS.timeoutMs),
    providersJson:z.string().default('').volatile(),
  })
}
export const Config = hostSchema()
export const secretName = (id,url) => `IMAGE_${id.toUpperCase().replaceAll('-','_')}_${createHash('sha256').update(url.trim().replace(/\/+$/,'')).digest('hex').slice(0,12).toUpperCase()}_API_KEY`
const modelId = id => typeof id === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_.:/-]{0,179}$/.test(id) && !id.split('/').some(part=>['','..','.'].includes(part))
const protocols = ['openai-images','gemini','replicate','fal','custom-rest']
const object = value => value && typeof value === 'object' && !Array.isArray(value)
function checkData(value,depth=0) {
  if (depth>24) throw new Error('Provider configuration too deep')
  if (!value || typeof value !== 'object') return
  for (const [k,v] of Object.entries(value)) {
    if (/^(?:__proto__|prototype|constructor|authorization|x-api-key|api[_-]?key|password|secret|access_token)$/i.test(k)) throw new Error('Unsafe field or inline credential; use the credential form')
    checkData(v,depth+1)
  }
}
export function readProviders(text,legacy) {
  const fallback = {id:'cpa',name:'CPA',protocol:'openai-images',model:legacy.model,baseURL:legacy.baseURL,apiKeyEnv:legacy.apiKeyEnv}
  let doc = {defaultProvider:'cpa',providers:[fallback]}
  if (text) {
    if (typeof text !== 'string' || text.length>524288) throw new Error('Invalid or oversized providersJson')
    try { doc = JSON.parse(text) } catch { throw new Error('Invalid provider JSON') }
    checkData(doc)
  }
  if (!Array.isArray(doc?.providers) || doc.providers.length>32) throw new Error('Expected 1–32 image providers')
  const providers = new Map()
  for (const p of doc.providers) {
    if (!object(p) || typeof p.id!=='string' || !/^[a-z][a-z0-9-]{0,31}$/.test(p.id) || providers.has(p.id)) throw new Error('Invalid or duplicate provider id')
    if (!protocols.includes(p.protocol) || !modelId(p.model) || typeof p.name!=='string' || !p.name.trim()) throw new Error(`${p.id}: invalid name, protocol or default model`)
    if (p.discovery!==undefined && typeof p.discovery!=='boolean') throw new Error('Invalid discovery flag')
    if (typeof p.baseURL !== 'string') throw new Error('Missing API root')
    p.baseURL = p.baseURL.trim().replace(/\/+$/,'')
    const url = new URL(p.baseURL)
    if (url.username || url.password || /[?#\\\s]/.test(p.baseURL) || !(url.protocol==='https:' || (url.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)))) throw new Error('Use HTTPS or loopback HTTP; no credentials or query strings in the API root')
    const original = p.id==='cpa' && p.protocol==='openai-images' && p.baseURL===legacy.baseURL && p.apiKeyEnv===legacy.apiKeyEnv
    if (p.protocol==='custom-rest') validateCustom(p)
    const anonymous = p.protocol==='custom-rest' && p.custom.auth==='none'
    if (!original && !anonymous && p.apiKeyEnv!==secretName(p.id,p.baseURL)) throw new Error(`${p.id}: credential must be bound to this API root via Settings`)
    p.anonymous = anonymous
    if (p.models == null) p.models=[]
    if (!Array.isArray(p.models) || p.models.length>200) throw new Error('Expected at most 200 configured models')
    const seen = new Set()
    p.models=p.models.map(row=>{
      const m=typeof row==='string'?{id:row}:row
      if (!modelId(m?.id) || seen.has(m.id) || (m.extraSchema!=null && !object(m.extraSchema))) throw new Error(`${p.id}: invalid or duplicate model`)
      if ((m.edit!==undefined && typeof m.edit!=='boolean') || (m.transparent!==undefined && typeof m.transparent!=='boolean') || (m.options!==undefined && !object(m.options))) throw new Error('Invalid model options')
      if (m.extraSchema) validateExtra({...m.extraSchema,required:[]},{})
      seen.add(m.id)
      return m
    })
    p.discovery=p.protocol!=='custom-rest' && p.discovery!==false
    providers.set(p.id,p)
  }
  if (!providers.has(doc.defaultProvider)) throw new Error('Select a configured default provider')
  return {providers,defaultProvider:doc.defaultProvider}
}

const forbidden = /^(?:api[_-]?key|authorization|token|headers?|body|endpoint|url|baseURL|model|prompt|size|quality|background|image(?:s|\[\])?|n|stream|webhook|callback_url|__proto__|constructor|prototype)$/i
export function createRoute(p,resolveKey,fetchImpl) {
  let fetched=[], lastError, lastSuccess, pending
  const specs=()=>{
    const all=new Map([[p.model,{id:p.model}]])
    for (const m of fetched) all.set(m.id,m)
    for (const m of p.models) all.set(m.id,{...all.get(m.id),...m,options:{...all.get(m.id)?.options,...m.options}})
    return all
  }
  const key=()=>p.anonymous?'':resolveKey(p.apiKeyEnv)
  async function discover(signal) {
    const io=makeIO(p,await key(),signal,fetchImpl)
    const rows=p.protocol==='openai-images'
      ? extractImageModels(await io.json('/models',{headers:{Authorization:`Bearer ${io.apiKey}`}})).map(id=>({id}))
      : await discoverNative(p,io)
    const valid=rows.filter(m=>modelId(m?.id)).slice(0,500)
    if (!valid.length) throw new Error('No image models detected; using configured or cached entries')
    fetched=valid
    lastSuccess=new Date().toISOString()
    lastError=undefined
  }
  return {
    p, specs,
    models:()=>[p.model,...[...specs().keys()].filter(id=>id!==p.model).sort()],
    status:()=>({discovery:p.discovery,lastSuccess:lastSuccess??null,warning:lastError??null}),
    async refresh(signal) {
      if (!p.discovery) return
      const deadline=AbortSignal.timeout(p.protocol==='openai-images'?5000:20000)
      pending ??= discover(signal?AbortSignal.any([signal,deadline]):deadline)
        .catch(e=>{lastError=/HTTP \d{3}/.exec(e.message)?.[0] || 'Discovery unavailable; check credential, endpoint and model IDs. Using cached/manual list.'})
        .finally(()=>{pending=null})
      await pending
      signal?.throwIfAborted()
    },
    async generate(input,signal) {
      const spec=specs().get(input.model)
      if (!spec) throw new Error(`Unknown image model for ${p.id}. Available: ${this.models().slice(0,50).join(', ')}. ${lastError??''}`)
      if (input.references.length && spec.edit===false) throw new Error(`${p.id}/${spec.id} does not support edits`)
      if (input.background==='transparent' && spec.transparent===false) throw new Error('Transparency unsupported for this model')
      const extra=input.extra??{}
      if (!object(extra) || Object.keys(extra).some(k=>forbidden.test(k))) throw new Error('Invalid or reserved extra parameter')
      validateExtra(spec.extraSchema,extra)
      const apiKey=await key()
      signal.throwIfAborted()
      const io=makeIO(p,apiKey,signal,fetchImpl)
      try {
        if (p.protocol==='openai-images') {
          if (input.aspect_ratio || input.resolution) throw new Error('Use size instead of aspect_ratio/resolution for OpenAI Images')
          return await requestImages({...input,extra,baseURL:p.baseURL,apiKey,signal,io,minimal:p.id!=='cpa'})
        }
        const generate=p.protocol==='custom-rest'?generateCustom:generateNative
        return await generate(p,{...input,extra,spec},io)
      } catch (error) {
        signal.throwIfAborted()
        const msg=String(error.message??'Request failed')
        throw new Error(`${p.id}/${spec.id}: ${(apiKey?msg.replaceAll(apiKey,'[redacted]'):msg).replace(/https?:\/\/\S+/gi,'[URL]').slice(0,400)}`)
      }
    },
  }
}
