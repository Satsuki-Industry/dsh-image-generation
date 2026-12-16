import test from 'node:test'
import assert from 'node:assert/strict'
import { generateNative, discoverNative } from '../src/native.js'

const base = { prompt: '青花瓷', size: '1536x1024', references: [], quality: 'auto', extra: {} }
const reference = { mime: 'image/png', data: Uint8Array.of(97) }
const fal = { protocol: 'fal', model: 'fal-ai/flux/dev', baseURL: 'https://queue.fal.run' }
const replicate = { protocol: 'replicate', model: 'vendor/flux' }
const gemini = { protocol: 'gemini', model: 'gemini-3.1-flash-image' }
const submit = (p, io, options = {}) => generateNative(p, { ...base, model: p.model, ...options }, io)

function mock(...results) {
  const requests = []
  const controller = new AbortController()
  return {
    controller, requests, signal: controller.signal, apiKey: 'fixture',
    async json(path, init = {}) {
      requests.push({ path, ...init, body: init.body && JSON.parse(init.body) })
      assert.ok(results.length, `unexpected request ${path}`)
      return results.shift()
    },
    async image(source) { return { bytes: Buffer.from('img'), mediaType: 'image/png', source } },
    async wait(ms) { assert.ok(ms > 0) },
  }
}

test('Gemini discovers paged image candidates, not text, embeddings or Imagen', async () => {
  const io = mock({ models: [{ name: 'models/gemini-3-flash' }, { name: 'models/imagen-4' }], nextPageToken: 'a&b' },
    { models: [{ name: `models/${gemini.model}`, supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-other-image', supportedGenerationMethods: ['embedContent'] }] })
  assert.deepEqual(await discoverNative(gemini, io), [{ id: gemini.model, edit: true }])
  assert.equal(io.requests[0].headers['x-goog-api-key'], 'fixture')
  assert.match(io.requests[1].path, /pageToken=a%26b/)
})

test('Gemini sends inline references and skips internal image parts', async () => {
  const io = mock({ candidates: [{ content: { parts: [
    { thought: true, inlineData: { mimeType: 'image/png', data: 'ignored' } },
    { inlineData: { mimeType: 'image/png', data: 'final' } },
  ] } }] })
  assert.equal((await submit(gemini, io, { references: [reference], resolution: '2K' })).source, 'final')
  const { path, body } = io.requests[0]
  assert.equal(path, `/models/${gemini.model}:generateContent`)
  assert.deepEqual(body.generationConfig.imageConfig, { aspectRatio: '3:2', imageSize: '2K' })
  assert.deepEqual(body.contents[0].parts, [{ text: base.prompt }, { inlineData: { mimeType: 'image/png', data: 'YQ==' } }])
  await assert.rejects(submit(gemini, mock({ promptFeedback: { blockReason: 'SAFETY' } })), /SAFETY/)
})

const schema = { properties: {
  prompt: { type: 'string' }, seed: { type: 'integer', minimum: 0 }, api_key: { type: 'string' },
  image_input: { type: 'array', items: { type: 'string' } }, aspect_ratio: { type: 'string' },
}, required: ['prompt', 'image_input'] }

test('Replicate schemas recognize pinned versions and required image arrays', async () => {
  const doc = { components: { schemas: { Input: schema } } }
  const io = mock({ latest_version: { openapi_schema: doc } }, { openapi_schema: doc })
  const specs = await discoverNative({ ...replicate, models: [{ id: 'vendor/pinned', options: { version: 'v123' } }] }, io)
  assert.deepEqual(io.requests.map(r => r.path), ['/models/vendor/flux', '/models/vendor/pinned/versions/v123'])
  for (const spec of specs) {
    assert.equal(spec.edit, true)
    assert.equal(spec.options.multiple, true)
    assert.equal(spec.options.requiresImage, true)
    assert.deepEqual(spec.extraSchema.properties, { seed: { type: 'integer', minimum: 0 } })
    await assert.rejects(submit(replicate, io, { spec }), /requires a reference/)
  }
})

test('Replicate submits once, polls with bearer auth and ignores returned URLs', async () => {
  const io = mock({ id: 'job1', status: 'starting', urls: { get: 'https://other.invalid' } },
    { status: 'processing' }, { status: 'succeeded', output: ['https://cdn.invalid/out.png'] })
  assert.equal((await submit(replicate, io, { extra: { seed: 0 } })).source, 'https://cdn.invalid/out.png')
  assert.deepEqual(io.requests.map(r => r.path), ['/models/vendor/flux/predictions', '/predictions/job1', '/predictions/job1'])
  assert.deepEqual(io.requests[0].body, { input: { prompt: base.prompt, seed: 0, aspect_ratio: '3:2' } })
  assert.ok(io.requests.every(r => r.headers.Authorization === 'Bearer fixture'))
})

test('Replicate supports community version and model-specific dimension fields', async () => {
  const io = mock({ id: 'job', status: 'succeeded', output: 'https://cdn.invalid/image' })
  await submit(replicate, io, { references: [reference], spec: { edit: true, options: { version: 'abc', sizeMode: 'dimensions' } } })
  assert.equal(io.requests[0].path, '/predictions')
  assert.deepEqual(io.requests[0].body, { version: 'abc', input: {
    prompt: base.prompt, width: 1536, height: 1024, image: 'data:image/png;base64,YQ==',
  } })
})

test('fal discovery requests only configured IDs and expands a local OpenAPI input reference', async () => {
  const io = mock()
  io.falModels = async query => {
    assert.equal(new URLSearchParams(query).get('expand'), 'openapi-3.0')
    assert.equal(new URLSearchParams(query).get('endpoint_id'), fal.model)
    const post = { requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/DevInput' } } } } }
    return { models: [{ endpoint_id: fal.model, openapi: {
      paths: { [`/${fal.model}`]: { post } }, components: { schemas: { DevInput: schema } },
    } }, { endpoint_id: 'unrequested/app' }] }
  }
  const specs = await discoverNative(fal, io)
  assert.equal(specs.length, 1)
  assert.equal(specs[0].options.imageField, 'image_input')
  assert.equal(specs[0].options.sizeMode, 'aspect_ratio')
  assert.equal(io.requests.length, 0)
})

test('fal queue uses owner/app without subpath and retrieves the finished image', async () => {
  const io = mock({ request_id: 'job-2', status_url: 'https://other.invalid' }, { status: 'IN_QUEUE' },
    { status: 'IN_PROGRESS' }, { status: 'COMPLETED' }, { images: [{ url: 'https://cdn.invalid/img' }] })
  const spec = { options: { imageField: 'image_urls' } }
  const image = await submit(fal, io, { references: [reference, reference], spec })
  assert.equal(image.source, 'https://cdn.invalid/img')
  const root = '/fal-ai/flux/requests/job-2'
  assert.deepEqual(io.requests.map(r => r.path), [`/${fal.model}`, ...Array(3).fill(`${root}/status`), root])
  assert.ok(io.requests.every(r => r.headers.Authorization === 'Key fixture'))
  assert.deepEqual(io.requests[0].body.image_size, { width: 1536, height: 1024 })
  assert.deepEqual(io.requests[0].body.image_urls, Array(2).fill('data:image/png;base64,YQ=='))
})

for (const [provider, job, method, path] of [
  [fal, { request_id: 'j' }, 'PUT', '/fal-ai/flux/requests/j/cancel'],
  [replicate, { id: 'j', status: 'processing' }, 'POST', '/predictions/j/cancel'],
]) {
  test(`${provider.protocol}: abort sends one bounded cancellation with a fresh signal`, async () => {
    const io = mock(job, null)
    io.wait = async () => io.controller.abort()
    await assert.rejects(submit(provider, io), { name: 'AbortError' })
    assert.equal(io.requests.length, 2)
    assert.equal(io.requests[1].path, path)
    assert.equal(io.requests[1].method, method)
    assert.equal(io.requests[1].signal.aborted, false)
  })
}

test('terminal failures, malformed IDs and incompatible options stop safely', async () => {
  const io = mock({ request_id: 'job' }, { status: 'COMPLETED', error: 'failed', error_type: 'invalid_input' })
  await assert.rejects(submit(fal, io), /invalid_input/)
  assert.equal(io.requests.length, 2)
  await assert.rejects(submit(replicate, mock({ id: 'job', status: 'failed' })), /failed/)
  await assert.rejects(submit(fal, mock({ request_id: '../escape' })), /ID/)
  await assert.rejects(submit(gemini, io, { extra: { apiKey: 'override' } }), /Reserved/)
  await assert.rejects(submit(fal, io, { model: 'owner/../other' }), /ID/)
  await assert.rejects(submit(gemini, io, { quality: 'high' }), /quality/)
  assert.equal(io.requests.length, 2)
})
