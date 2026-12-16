import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import {
  apply,
  buildImageGenTool,
  createGateway,
  formatGeneratedImageText,
  parseToolArguments,
} from '../index.js'
import { imageApiUrl, normalizeBaseURL, normalizeConfig } from '../src/config.js'
import {
  decodeGeneratedImage,
  extractErrorMessage,
  requestImages,
  sniffImageMediaType,
} from '../src/image-api.js'
import { createImageModelCatalog, extractImageModels, isImageModelId } from '../src/model-catalog.js'
import { collectRecentImageRefs } from '../src/references.js'
import { readProviders, secretName } from '../src/providers.js'
import { makeIO, publicIP } from '../src/transport.js'

const CRC_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n += 1) {
  let c = n
  for (let k = 0; k < 8; k += 1) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  CRC_TABLE[n] = c >>> 0
}

function crc32(bytes) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function pngChunk(type, data) {
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(typeAndData))
  return Buffer.concat([length, typeAndData, crc])
}

/** Build a valid opaque 1x1 RGBA PNG without external image libraries. */
function makePng() {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(1, 0)
  header.writeUInt32BE(1, 4)
  header[8] = 8
  header[9] = 6
  const pixels = deflateSync(Buffer.from([0, 0x33, 0x77, 0xcc, 0xff]))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', pixels),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

function pngDimensions(bytes) {
  if (!Buffer.from(bytes).subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    throw new Error('test attachment is not a PNG')
  }
  return { width: Buffer.from(bytes).readUInt32BE(16), height: Buffer.from(bytes).readUInt32BE(20) }
}

function serverImageResponse() {
  return { status: 200, body: { created: 1, data: [{ b64_json: makePng().toString('base64') }] } }
}

test('multi-provider settings, credential boundaries, refresh and switching defaults',async()=>{
  const root=await mkdtemp(path.join(tmpdir(),'image-gateway-'))
  const a=await withServer(), b=await withServer()
  try {
    const ctx=makeContext(root),tools=new Map(),events={}
    ctx.on=(event,fn)=>{events[event]=fn}
    ctx.tools.register=tool=>{
      assert.ok(!tools.has(tool.name)); tools.set(tool.name,tool)
      return ()=>tools.delete(tool.name)
    }
    const cpa={id:'cpa',name:'CPA',protocol:'openai-images',baseURL:a.baseURL,model:'gpt-image-2',apiKeyEnv:'TEST_KEY'}
    const demo={id:'demo',name:'Demo',protocol:'custom-rest',baseURL:b.baseURL,model:'draw',apiKeyEnv:secretName('demo',b.baseURL),
      models:[{id:'draw',extraSchema:{properties:{seed:{type:'integer'}}}}],
      custom:{generate:{path:'/draw',body:{text:'{{prompt}}',seed:'{{extra.seed}}'}},response:{imagePath:'$.data[0].b64_json'}}}
    const config={providers:[cpa,demo],defaultProvider:'cpa'}
    ctx.credentials.resolve=async ref=>({value:ref===demo.apiKeyEnv?'keyB':'keyA'})
    await apply(ctx,{baseURL:a.baseURL,apiKeyEnv:'TEST_KEY',providersJson:{get:()=>JSON.stringify(config)}})
    const run=(name,args)=>tools.get(name).execute(args,{signal:new AbortController().signal,callId:'x',agent:{session:{id:'abc'}}})
    assert.equal(tools.size,4)
    const list=JSON.parse(await run('image_list_models',{offset:0}))
    assert.equal(list.providers.length,2)
    assert.equal(JSON.parse(await run('image_model_info',{provider:'demo'})).extraSchema.properties.seed.type,'integer')
    assert.equal((await run('image_gen',{prompt:'hi',provider:'demo',extra:{seed:0}})).provider,'demo')
    assert.equal(b.captures[0].headers.authorization,'Bearer keyB')
    assert.deepEqual(JSON.parse(b.captures[0].body),{text:'hi',seed:0})
    await assert.rejects(run('image_gen',{prompt:'x',provider:'demo',extra:{seed:'wrong'}}),/integer/)
    await assert.rejects(run('image_gen',{prompt:'x',provider:'missing'}),/Unknown/)
    assert.equal(b.captures.length,1)
    assert.equal((await run('image_gen',{prompt:'default'})).provider,'cpa')
    assert.equal(a.captures[0].headers.authorization,'Bearer keyA')
    config.defaultProvider='demo'; events['loader/volatile-update']()
    assert.equal((await run('image_gen',{prompt:'new default'})).provider,'demo')
    assert.equal(a.captures.length,1)
    assert.equal(b.captures.length,2)
    demo.baseURL=a.baseURL
    assert.throws(()=>readProviders(JSON.stringify(config),cpa),/credential/)
  } finally { await a.close(); await b.close(); await rm(root,{recursive:true,force:true}) }
})

test('transport refuses private downloads, cross-host API paths, redirects and leaked error bodies',async()=>{
  for (const address of ['::1','::ffff:127.0.0.1','127.0.0.1','169.254.169.254','10.1.1.1','192.168.2.1','fc00::1']) assert.equal(publicIP(address),false)
  assert.ok(publicIP('8.8.8.8'))
  const io=makeIO({id:'test',baseURL:'https://example.test/v1'},'token',new AbortController().signal,async(url,init)=>{
    assert.equal(init.redirect,'error');return new Response('token',{status:403})
  })
  assert.throws(()=>io.json('//other.example/path'),/Relative/)
  assert.throws(()=>io.json('../private'),/outside/)
  await assert.rejects(io.json('/models'),e=>/HTTP 403/.test(e.message)&&!e.message.includes('token'))
  await assert.rejects(io.image('https://127.0.0.1/a'),/Non-public/)
})

const DEFAULT_MODEL_CATALOG = {
  object: 'list',
  data: [
    { id: 'gpt-6.3-astra', object: 'model', owned_by: 'openai' },
    { id: 'gpt-image-2.5', object: 'model', owned_by: 'openai' },
    { id: 'gpt-image-2', object: 'model', owned_by: 'openai' },
    { id: 'gpt-image-1.5', object: 'model', owned_by: 'openai' },
    { id: 'gpt-image-2.5-flare', object: 'model', owned_by: 'openai' },
  ],
}

async function withServer(responder = serverImageResponse, options = {}) {
  const captures = []
  const modelRequests = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks)
    if (req.url === '/v1/models') {
      modelRequests.push({ method: req.method, url: req.url, headers: req.headers, body })
      const configured = typeof options.models === 'function' ? await options.models(modelRequests.length - 1) : options.models
      if (configured && configured.status && configured.status !== 200) {
        res.writeHead(configured.status, { 'content-type': configured.contentType ?? 'application/json' })
        res.end(configured.bodyText ?? JSON.stringify(configured.body))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(configured ?? DEFAULT_MODEL_CATALOG))
      return
    }
    captures.push({ method: req.method, url: req.url, headers: req.headers, body })
    const response = typeof responder === 'function' ? await responder(req, captures.length - 1) : responder
    res.writeHead(response.status ?? 200, { 'content-type': response.contentType ?? 'application/json' })
    res.end(response.bodyText ?? JSON.stringify(response.body))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    baseURL: `http://127.0.0.1:${port}/v1`,
    captures,
    modelRequests,
    async close() {
      await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    },
  }
}

function fakeFs(root) {
  return {
    async resolve(requested, opts = {}) {
      return { displayPath: path.resolve(opts.cwd ?? root, requested), targetKey: path.resolve(opts.cwd ?? root, requested) }
    },
    async stat(target) {
      try {
        const info = await stat(target.targetKey)
        return { type: info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'other', size: info.size }
      } catch {
        return undefined
      }
    },
    async readBytes(target, _signal, maxBytes) {
      const data = await readFile(target.targetKey)
      if (data.length > maxBytes) {
        const error = new Error('file too large')
        error.code = 'FS_TOO_LARGE'
        throw error
      }
      return data
    },
    async writeBytes(target, data, expected) {
      try {
        await writeFile(target.targetKey, data, { flag: expected?.kind === 'createIfAbsent' ? 'wx' : 'w' })
      } catch (error) {
        if (error.code === 'EEXIST') {
          const exists = new Error('already exists')
          exists.code = 'FS_NOT_OBSERVED'
          throw exists
        }
        throw error
      }
    },
    processPath(target) {
      return target.targetKey
    },
  }
}

function makeContext(root, options = {}) {
  const attachmentStore = new Map()
  let attachmentSeq = 0
  let writeFailure = options.writeFailure
  const ctx = {
    _tools: [],
    _attachmentStore: attachmentStore,
    tools: {
      register(tool) {
        ctx._tools.push(tool)
        return () => {}
      },
    },
    effect(fn) {
      return fn()
    },
    get(serviceName) {
      return ctx[serviceName]
    },
    fs: {
      ...fakeFs(root),
      async writeBytes(target, data, expected, signal, policy) {
        if (writeFailure) throw new Error(writeFailure)
        return fakeFs(root).writeBytes(target, data, expected)
      },
    },
    credentials: {
      async resolve(ref) {
        if (options.credential === undefined) return ref === 'TEST_KEY' ? { value: 'test-secret', source: 'test' } : undefined
        return options.credential
      },
    },
    attachments: {
      async saveImage({ data, mediaType, name }) {
        const { width, height } = pngDimensions(data)
        attachmentSeq += 1
        const ref = {
          attachmentId: `att_${attachmentSeq}`,
          mediaType,
          bytes: data.length,
          width,
          height,
          ...(name ? { name } : {}),
        }
        attachmentStore.set(ref.attachmentId, { ref, data: Buffer.from(data) })
        return ref
      },
      async readImage(ref) {
        const stored = attachmentStore.get(ref.attachmentId)
        if (!stored) throw new Error('attachment not found')
        return stored
      },
    },
    workingDirectory: {
      async ensure() {
        return root
      },
    },
    sandboxPolicy: {
      resolve() {
        return { mode: options.mode ?? 'workspace-write', workspaceRoot: root }
      },
    },
  }
  return ctx
}

test('normalizeConfig validates and normalizes CPA/OpenAI-compatible settings', () => {
  assert.deepEqual(normalizeConfig({}), {
    baseURL: 'http://127.0.0.1:8317/v1',
    apiKeyEnv: 'CPA_API_KEY',
    model: 'gpt-image-2',
    saveDirectory: 'generated_images',
    timeoutMs: 300000,
  })
  assert.equal(normalizeBaseURL('https://example.test:8443/'), 'https://example.test:8443/v1')
  assert.equal(normalizeBaseURL('https://example.test:8443/v1/'), 'https://example.test:8443/v1')
  assert.equal(imageApiUrl('https://example.test/v1', 'generations'), 'https://example.test/v1/images/generations')
  assert.equal(imageApiUrl('https://example.test/v1', 'edits'), 'https://example.test/v1/images/edits')
  assert.throws(() => normalizeConfig({ typo: true }), /unknown option "typo"/)
  assert.throws(() => normalizeConfig({ baseURL: 'file:///etc/passwd' }), /http or https/)
  assert.throws(() => normalizeConfig({ saveDirectory: '../outside' }), /inside the session workspace/)
  assert.throws(() => normalizeConfig({ saveDirectory: 'C:\\outside' }), /inside the session workspace/)
  assert.throws(() => normalizeConfig({ timeoutMs: 10 }), /timeoutMs/)
})

test('parseToolArguments enforces the documented argument rules and defaults', () => {
  assert.deepEqual(parseToolArguments({ prompt: '  a red circle  ' }), {
    prompt: 'a red circle',
    referencedPaths: [],
    lastImages: null,
    transparentBackground: false,
    size: 'auto',
    quality: 'auto',
    model: null,
  })
  const full = parseToolArguments({
    prompt: 'edit it',
    num_last_images_to_include: 2,
    transparent_background: true,
    size: '1536x1024',
    quality: 'high',
    model: ' gpt-image-2.5-flare ',
  })
  assert.equal(full.lastImages, 2)
  assert.equal(full.transparentBackground, true)
  assert.equal(full.size, '1536x1024')
  assert.equal(full.quality, 'high')
  assert.equal(full.model, 'gpt-image-2.5-flare')
  assert.equal(parseToolArguments({ prompt: 'x', model: '' }).model, null)
  assert.equal(parseToolArguments({ prompt: 'x', model: null }).model, null)
  assert.throws(() => parseToolArguments({ prompt: 'x', model: 42 }), /model must be a string/)
  assert.throws(() => parseToolArguments({ prompt: ' ' }), /prompt must be a non-empty string/)
  assert.throws(() => parseToolArguments({ prompt: 'x', apiKey: 1 }), /unknown parameter "apiKey"/)
  assert.throws(() => parseToolArguments({ prompt: 'x', referenced_image_paths: ['a.png', 'b.png'], num_last_images_to_include: 1 }), /only one of/)
  const filledDefaults = parseToolArguments({
    prompt: 'a new image',
    referenced_image_paths: [],
    num_last_images_to_include: 0,
    transparent_background: false,
  })
  assert.deepEqual(filledDefaults.referencedPaths, [])
  assert.equal(filledDefaults.lastImages, null)
  assert.equal(parseToolArguments({ prompt: 'x', num_last_images_to_include: null }).lastImages, null)
  assert.equal(parseToolArguments({ prompt: 'x', referenced_image_paths: null }).referencedPaths.length, 0)
  assert.throws(() => parseToolArguments({ prompt: 'x', num_last_images_to_include: 6 }), /from 1 to 5/)
  assert.throws(() => parseToolArguments({ prompt: 'x', num_last_images_to_include: -1 }), /from 1 to 5/)
  assert.throws(() => parseToolArguments({ prompt: 'x', size: '2048x2048' }), /size must be one of/)
  assert.throws(() => parseToolArguments({ prompt: 'x', quality: 'ultra' }), /quality must be one of/)
})

test('image detection and response decoding reject non-images', () => {
  const png = makePng()
  assert.equal(sniffImageMediaType(png), 'image/png')
  assert.equal(sniffImageMediaType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
  assert.equal(sniffImageMediaType(Buffer.from('RIFF0000WEBP', 'ascii')), 'image/webp')
  assert.equal(sniffImageMediaType(Buffer.from('GIF89a...', 'ascii')), 'image/gif')
  assert.equal(sniffImageMediaType(Buffer.from('not an image', 'ascii')), undefined)
  const decoded = decodeGeneratedImage(png.toString('base64'))
  assert.equal(decoded.mediaType, 'image/png')
  assert.equal(Buffer.compare(decoded.bytes, png), 0)
  assert.throws(() => decodeGeneratedImage(Buffer.from('hello').toString('base64')), /not a supported PNG/)
  assert.throws(() => decodeGeneratedImage('***'), /malformed base64/)
  assert.throws(() => decodeGeneratedImage(''), /empty base64 image payload/)
  assert.equal(extractErrorMessage('{"error":{"message":"bad key"}}'), 'bad key')
  assert.equal(extractErrorMessage('{"detail":"size must be auto"}'), 'size must be auto')
  assert.equal(extractErrorMessage('plain body'), 'plain body')
})

test('recent image extraction takes the newest N images in chronological order', () => {
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'hi' }, { type: 'image', attachment: { attachmentId: 'a' } }] },
    { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
    { role: 'user', content: [{ type: 'image', attachment: { attachmentId: 'old-offloaded' }, offloaded: true }] },
    { role: 'tool', content: [{ type: 'image', attachment: { attachmentId: 'b' } }, { type: 'image', attachment: { attachmentId: 'c' } }] },
  ]
  assert.deepEqual(collectRecentImageRefs(messages, 2).map(ref => ref.attachmentId), ['b', 'c'])
  assert.deepEqual(collectRecentImageRefs(messages, 3).map(ref => ref.attachmentId), ['a', 'b', 'c'])
  assert.throws(() => collectRecentImageRefs(messages, 4), /only 3 were available/)
})

test('generation request posts the standalone Images JSON shape to CPA', async () => {
  const server = await withServer()
  try {
    const result = await requestImages({
      baseURL: server.baseURL,
      apiKey: 'test-secret',
      model: 'gpt-image-2',
      prompt: 'a red circle on white',
      size: '1024x1024',
      quality: 'low',
      background: 'opaque',
    })
    assert.equal(result.mediaType, 'image/png')
    assert.equal(server.captures.length, 1)
    const request = server.captures[0]
    assert.equal(request.method, 'POST')
    assert.equal(request.url, '/v1/images/generations')
    assert.equal(request.headers.authorization, 'Bearer test-secret')
    assert.match(request.headers['content-type'], /^application\/json/)
    assert.deepEqual(JSON.parse(request.body.toString('utf8')), {
      model: 'gpt-image-2',
      prompt: 'a red circle on white',
      size: '1024x1024',
      quality: 'low',
      background: 'opaque',
    })
  } finally {
    await server.close()
  }
})

test('edit requests use multipart image or image[] fields and preserve UTF-8 prompt', async () => {
  const server = await withServer()
  try {
    const png = makePng()
    await requestImages({
      baseURL: server.baseURL,
      apiKey: 'test-secret',
      model: 'gpt-image-2',
      prompt: '把背景换成蓝色，保留主体',
      size: 'auto',
      quality: 'auto',
      background: 'opaque',
      references: [{ name: 'ref one.png', mime: 'image/png', data: png }],
    })
    let request = server.captures[0]
    assert.equal(request.url, '/v1/images/edits')
    assert.match(request.headers['content-type'], /^multipart\/form-data; boundary=/)
    let body = request.body.toString('utf8')
    assert.match(body, /name="model"\r\n\r\ngpt-image-2\r\n/)
    assert.match(body, /name="prompt"\r\n\r\n把背景换成蓝色，保留主体\r\n/)
    assert.match(body, /name="background"\r\n\r\nopaque\r\n/)
    assert.doesNotMatch(body, /name="size"/)
    assert.doesNotMatch(body, /name="quality"/)
    assert.equal((body.match(/name="image"/g) ?? []).length, 1)
    assert.match(body, /filename="ref one\.png"/)

    await requestImages({
      baseURL: server.baseURL,
      apiKey: 'test-secret',
      model: 'gpt-image-2',
      prompt: 'combine these',
      size: '1024x1024',
      quality: 'high',
      background: 'transparent',
      references: [
        { name: 'a.png', mime: 'image/png', data: png },
        { name: 'b.png', mime: 'image/png', data: png },
      ],
    })
    request = server.captures[1]
    body = request.body.toString('utf8')
    assert.equal((body.match(/name="image\[\]"/g) ?? []).length, 2)
    assert.doesNotMatch(body, /\r\nname="image"\r\n/)
    assert.match(body, /name="size"\r\n\r\n1024x1024\r\n/)
    assert.match(body, /name="quality"\r\n\r\nhigh\r\n/)
    assert.match(body, /name="background"\r\n\r\ntransparent\r\n/)
  } finally {
    await server.close()
  }
})

test('HTTP failures surface the CPA error without hiding the status', async () => {
  const server = await withServer({
    status: 401,
    body: { error: { message: 'invalid api key' } },
  })
  try {
    await assert.rejects(
      requestImages({ baseURL: server.baseURL, apiKey: 'bad', model: 'gpt-image-2', prompt: 'x' }),
      /image request failed \(HTTP 401\): invalid api key/,
    )
  } finally {
    await server.close()
  }
})

test('image_gen full flow generates, saves, attaches, and renders an image block', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-imagegen-test-'))
  const server = await withServer()
  try {
    const ctx = makeContext(root)
    const settings = normalizeConfig({ baseURL: server.baseURL, apiKeyEnv: 'TEST_KEY' })
    const session = { id: 'session demo', header: { cwd: root }, deriveMessages: () => [] }
    const tool = buildImageGenTool(ctx, settings)
    const value = await tool.execute(
      {
        prompt: 'a small test image',
        size: '1024x1024',
        quality: 'low',
        transparent_background: false,
      },
      { callId: 'call_1', signal: new AbortController().signal, agent: { session } },
    )
    assert.equal(value.path, path.join(root, 'generated_images', 'session_demo', 'call_1.png'))
    assert.equal(value.edited, false)
    assert.equal(value.inputImages, 0)
    assert.equal(value.image.mediaType, 'image/png')
    assert.equal(value.image.width, 1)
    assert.equal(value.image.height, 1)
    assert.equal(value.image.name, 'call_1.png')
    assert.equal((await readFile(value.path)).length, makePng().length)
    assert.equal(server.captures[0].url, '/v1/images/generations')
    assert.equal(JSON.parse(server.captures[0].body.toString('utf8')).background, 'opaque')
    const rendered = tool.output.render({ prompt: 'a small test image' }, value)
    assert.equal(rendered.length, 2)
    assert.equal(rendered[0].type, 'text')
    assert.match(rendered[0].text, /Generated image saved to:/)
    assert.match(rendered[0].text, /already shown to the user/)
    assert.match(rendered[0].text, /backend returned 1x1/)
    assert.equal(rendered[1].type, 'image')
    assert.equal(rendered[1].attachment.attachmentId, value.image.attachmentId)
    assert.deepEqual(tool.output.presentationMeta({}, value), {
      provider: 'cpa',
      path: value.path,
      width: 1,
      height: 1,
      bytes: makePng().length,
      mediaType: 'image/png',
      model: 'gpt-image-2',
      requestedSize: '1024x1024',
      requestedQuality: 'low',
      edited: false,
    })
    assert.equal(tool.presentCall({ prompt: 'a small test image' }).title, 'Generate image')
    assert.equal(tool.presentCall({ prompt: 'edit it', referenced_image_paths: ['x.png'] }).title, 'Edit image')
    assert.equal(tool.presentCall({ prompt: 'new image', referenced_image_paths: [], num_last_images_to_include: 0 }).title, 'Generate image')
    assert.equal(tool.presentCall({ prompt: 'edit last', num_last_images_to_include: 1 }).title, 'Edit image')
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('image_gen edits a local reference path through /images/edits', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-imagegen-test-'))
  const server = await withServer()
  try {
    const refPath = path.join(root, 'reference.png')
    await writeFile(refPath, makePng())
    const ctx = makeContext(root)
    const settings = normalizeConfig({ baseURL: server.baseURL, apiKeyEnv: 'TEST_KEY' })
    const session = { id: 'session-edit', header: { cwd: root }, deriveMessages: () => [] }
    const tool = buildImageGenTool(ctx, settings)
    const value = await tool.execute(
      { prompt: 'make it warmer', referenced_image_paths: ['reference.png'], transparent_background: true, quality: 'medium' },
      { callId: 'call_edit', signal: new AbortController().signal, agent: { session } },
    )
    assert.equal(value.edited, true)
    assert.equal(value.inputImages, 1)
    assert.equal(value.requestedQuality, 'medium')
    assert.equal(value.requestedSize, 'auto')
    assert.equal(server.captures.length, 1)
    assert.equal(server.captures[0].url, '/v1/images/edits')
    const body = server.captures[0].body.toString('utf8')
    assert.match(body, /name="image"/)
    assert.ok(server.captures[0].body.includes(makePng()))
    assert.ok(await stat(path.join(root, 'generated_images', 'session-edit', 'call_edit.png')))
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('image_gen can edit the newest conversation image without a local path', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-imagegen-test-'))
  const server = await withServer()
  try {
    const ctx = makeContext(root)
    const first = await ctx.attachments.saveImage({ data: makePng(), mediaType: 'image/png', name: 'first.png' })
    const second = await ctx.attachments.saveImage({ data: makePng(), mediaType: 'image/png', name: 'second.png' })
    const messages = [
      { role: 'user', content: [{ type: 'image', attachment: first }] },
      { role: 'tool', content: [{ type: 'image', attachment: second }] },
    ]
    const session = { id: 'session-recent', header: { cwd: root }, deriveMessages: () => messages }
    const tool = buildImageGenTool(ctx, normalizeConfig({ baseURL: server.baseURL, apiKeyEnv: 'TEST_KEY' }))
    const value = await tool.execute(
      { prompt: 'change only the second image', num_last_images_to_include: 1 },
      { callId: 'call_recent', signal: new AbortController().signal, agent: { session } },
    )
    assert.equal(value.edited, true)
    assert.equal(value.inputImages, 1)
    assert.equal(value.requestedQuality, 'auto')
    assert.equal(server.captures[0].url, '/v1/images/edits')
    const body = server.captures[0].body.toString('utf8')
    assert.match(body, /filename="conversation-1\.png"/)
    assert.doesNotMatch(body, /name="size"/)
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('image_gen refuses read-only sessions before making a billable request', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-imagegen-test-'))
  const server = await withServer()
  try {
    const ctx = makeContext(root, { mode: 'read-only' })
    const tool = buildImageGenTool(ctx, normalizeConfig({ baseURL: server.baseURL, apiKeyEnv: 'TEST_KEY' }))
    await assert.rejects(
      tool.execute(
        { prompt: 'should not call' },
        { callId: 'call_ro', signal: new AbortController().signal, agent: { session: { id: 's', header: { cwd: root }, deriveMessages: () => [] } } },
      ),
      /read-only/,
    )
    assert.equal(server.captures.length, 0)
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('image_gen reports a missing credential before calling the service', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-imagegen-test-'))
  const server = await withServer()
  try {
    const ctx = makeContext(root, { credential: undefined })
    ctx.credentials.resolve = async () => undefined
    const tool = buildImageGenTool(ctx, normalizeConfig({ baseURL: server.baseURL, apiKeyEnv: 'MISSING_KEY' }))
    await assert.rejects(
      tool.execute(
        { prompt: 'x' },
        { callId: 'call_key', signal: new AbortController().signal, agent: { session: { id: 's', header: { cwd: root }, deriveMessages: () => [] } } },
      ),
      /MISSING_KEY.*not configured/,
    )
    assert.equal(server.captures.length, 0)
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('image_gen still returns an attached image if saving a workspace copy fails', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-imagegen-test-'))
  const server = await withServer()
  try {
    const ctx = makeContext(root, { writeFailure: 'disk full' })
    const tool = buildImageGenTool(ctx, normalizeConfig({ baseURL: server.baseURL, apiKeyEnv: 'TEST_KEY' }))
    const value = await tool.execute(
      { prompt: 'save failure still shown' },
      { callId: 'call_save_fail', signal: new AbortController().signal, agent: { session: { id: 's', header: { cwd: root }, deriveMessages: () => [] } } },
    )
    assert.equal(value.path, null)
    assert.match(value.saveError, /disk full/)
    assert.match(formatGeneratedImageText(value), /could not be saved to the workspace/)
    const rendered = tool.output.render({}, value)
    assert.equal(rendered[1].type, 'image')
    assert.match(rendered[0].text, /could not be saved/)
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('image model ids are selected from a CPA /models catalog and include common image families', () => {
  assert.equal(isImageModelId('gpt-image-2'), true)
  assert.equal(isImageModelId('gpt-image-2.6-sunburst'), true)
  assert.equal(isImageModelId('dall-e-3'), true)
  assert.equal(isImageModelId('imagen-3.0'), true)
  assert.equal(isImageModelId('flux.1-dev'), true)
  assert.equal(isImageModelId('gpt-6.3-astra'), false)
  assert.equal(isImageModelId('codex-auto-review'), false)
  assert.equal(isImageModelId(''), false)
  assert.equal(isImageModelId(null), false)
  assert.deepEqual(extractImageModels({
    object: 'list',
    data: [
      { id: 'gpt-6.3-astra' },
      { id: 'gpt-image-2.5' },
      'gpt-image-2',
      { id: 'gpt-image-2.5' },
      { id: 'dall-e-3' },
      { name: 'imagen-3.0' },
      { id: 'flux.1-dev' },
      null,
      { id: 'codex-auto-review' },
    ],
  }), ['gpt-image-2.5', 'gpt-image-2', 'dall-e-3', 'imagen-3.0', 'flux.1-dev'])
  assert.deepEqual(extractImageModels({ models: [{ id: 'gpt-image-2' }] }), ['gpt-image-2'])
  assert.deepEqual(extractImageModels({ data: 'not-an-array' }), [])
})

test('CPA image model catalog refreshes, notifies on changes, and keeps the last good list on errors', async () => {
  let currentModels = {
    object: 'list',
    data: [
      { id: 'gpt-6.3-astra' },
      { id: 'gpt-image-2.5' },
      { id: 'gpt-image-2' },
      { id: 'gpt-image-1.5' },
    ],
  }
  const server = await withServer(serverImageResponse, { models: () => currentModels })
  try {
    const catalog = createImageModelCatalog({
      baseURL: server.baseURL,
      defaultModel: 'gpt-image-2',
      resolveApiKey: async () => 'catalog-secret',
    })
    const notifications = []
    catalog.subscribe(models => notifications.push(models))
    assert.deepEqual(catalog.models, ['gpt-image-2'])
    const first = await catalog.refresh()
    assert.deepEqual(first, {
      models: ['gpt-image-2', 'gpt-image-1.5', 'gpt-image-2.5'],
      changed: true,
    })
    assert.deepEqual(catalog.models, ['gpt-image-2', 'gpt-image-1.5', 'gpt-image-2.5'])
    assert.equal(catalog.loaded, true)
    assert.equal(server.modelRequests.length, 1)
    assert.equal(server.modelRequests[0].headers.authorization, 'Bearer catalog-secret')
    assert.equal((await catalog.refresh()).changed, false)
    assert.equal(notifications.length, 1)

    currentModels = { object: 'list', data: [{ id: 'gpt-image-2.6' }, { id: 'gpt-6.3-astra' }] }
    const changed = await catalog.refresh()
    assert.equal(changed.changed, true)
    assert.deepEqual(changed.models, ['gpt-image-2', 'gpt-image-2.6'])
    assert.deepEqual(notifications.at(-1), ['gpt-image-2', 'gpt-image-2.6'])

    currentModels = { status: 502, body: { error: { message: 'catalog temporarily down' } } }
    await assert.rejects(catalog.refresh(), /could not fetch CPA image model catalog \(HTTP 502\): catalog temporarily down/)
    assert.deepEqual(catalog.models, ['gpt-image-2', 'gpt-image-2.6'])
    assert.match(catalog.lastError.message, /catalog temporarily down/)
  } finally {
    await server.close()
  }
})

test('image_gen uses an explicit CPA model for one call and rejects non-image or unknown models', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-imagegen-test-'))
  const server = await withServer()
  try {
    const ctx = makeContext(root)
    const settings = normalizeConfig({ baseURL: server.baseURL, apiKeyEnv: 'TEST_KEY' })
    const catalog = createGateway(ctx, settings, '')
    await catalog.refresh(catalog.route())
    const tool = buildImageGenTool(ctx, settings, catalog)
    assert.deepEqual(tool.parameters.properties.model.enum, [
      'gpt-image-2', 'gpt-image-1.5', 'gpt-image-2.5', 'gpt-image-2.5-flare',
    ])
    const session = { id: 's', header: { cwd: root }, deriveMessages: () => [] }
    const exec = callId => ({ callId, signal: new AbortController().signal, agent: { session } })

    const value = await tool.execute(
      { prompt: 'a blue circle', model: 'gpt-image-2.5-flare', quality: 'low', size: '1024x1024' },
      exec('call_model_override'),
    )
    assert.equal(value.model, 'gpt-image-2.5-flare')
    assert.match(formatGeneratedImageText(value), /Model: gpt-image-2\.5-flare/)
    assert.equal(tool.output.presentationMeta({}, value).model, 'gpt-image-2.5-flare')
    assert.equal(server.captures.length, 1)
    assert.equal(JSON.parse(server.captures[0].body.toString('utf8')).model, 'gpt-image-2.5-flare')
    assert.equal(server.modelRequests.length, 2)

    const beforeInvalid = server.captures.length
    await assert.rejects(
      tool.execute({ prompt: 'bad model', model: 'gpt-6.3-astra' }, exec('call_bad_model')),
      /Unknown image model for cpa.*gpt-image-2, gpt-image-1\.5, gpt-image-2\.5, gpt-image-2\.5-flare/,
    )
    assert.equal(server.captures.length, beforeInvalid)
    assert.equal(server.modelRequests.length, 3)

    const defaulted = await tool.execute({ prompt: 'use the default image model' }, exec('call_default_model'))
    assert.equal(defaulted.model, 'gpt-image-2')
    assert.equal(JSON.parse(server.captures[1].body.toString('utf8')).model, 'gpt-image-2')
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('image_gen keeps working with the default model when the CPA model list is unavailable', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-imagegen-test-'))
  const server = await withServer(serverImageResponse, {
    models: { status: 500, body: { error: { message: 'catalog down' } } },
  })
  try {
    const ctx = makeContext(root)
    const settings = normalizeConfig({ baseURL: server.baseURL, apiKeyEnv: 'TEST_KEY' })
    const catalog = createGateway(ctx, settings, '')
    const tool = buildImageGenTool(ctx, settings, catalog)
    const session = { id: 's', header: { cwd: root }, deriveMessages: () => [] }
    const value = await tool.execute(
      { prompt: 'should still generate' },
      { callId: 'call_catalog_down', signal: new AbortController().signal, agent: { session } },
    )
    assert.equal(value.model, 'gpt-image-2')
    assert.equal(server.captures.length, 1)
    await assert.rejects(
      tool.execute(
        { prompt: 'unknown model', model: 'gpt-image-2.5' },
        { callId: 'call_catalog_down_explicit', signal: new AbortController().signal, agent: { session } },
      ),
      /Unknown image model for cpa.*HTTP 500/,
    )
    assert.equal(server.captures.length, 1)
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})

test('apply registers image_gen, pulls CPA image models, and refreshes its schema', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'dsh-imagegen-test-'))
  const server = await withServer()
  try {
    const ctx = makeContext(root)
    await apply(ctx, { baseURL: server.baseURL, apiKeyEnv: 'TEST_KEY', model: 'gpt-image-2', timeoutMs: 123456 })
    assert.ok(ctx._tools.length >= 2, 'initial registration plus catalog-refreshed registration')
    const latest = ctx._tools[ctx._tools.length - 1]
    assert.equal(latest.name, 'image_gen')
    assert.equal(latest.timeoutMs, 123456)
    assert.match(latest.description, /cpa\/gpt-image-2/)
    assert.match(latest.description, /generated_images/)
    assert.deepEqual(latest.parameters.properties.model.enum, [
      'gpt-image-2', 'gpt-image-1.5', 'gpt-image-2.5', 'gpt-image-2.5-flare',
    ])
    const customDirectory = buildImageGenTool(ctx, normalizeConfig({
      baseURL: 'https://example.test/v1', apiKeyEnv: 'TEST_KEY', saveDirectory: 'artifacts/ai images',
    }))
    assert.match(customDirectory.description, /artifacts\/ai images/)
    assert.doesNotMatch(customDirectory.description, /generated_images/)
    assert.equal(latest.parameters.required[0], 'prompt')
    assert.equal(latest.output.schema.type, 'object')

    assert.match(latest.parameters.properties.model.description, /image_list_models/)
    assert.ok(server.modelRequests.length >= 1)
    assert.equal(server.modelRequests[0].headers.authorization, 'Bearer test-secret')
  } finally {
    await server.close()
    await rm(root, { recursive: true, force: true })
  }
})
