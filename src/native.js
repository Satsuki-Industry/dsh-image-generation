// Never follow provider-returned polling URLs with credentials. Build relative
// paths from validated IDs and let the host handle all network access.
import { importExtraSchema, isExtraKey } from './custom.js'

function segment(value) {
  if (typeof value !== 'string' || !/^[\w-][\w.-]{0,199}$/.test(value)) {
    throw new Error('Invalid or missing native model, version or task ID')
  }
  return value
}

function endpoint(protocol, id) {
  const parts = id.split('/')
  if (parts.length < 2 || (protocol === 'replicate' && parts.length !== 2)) throw new Error(`${protocol} requires an owner/model ID`)
  return parts.map(segment).join('/')
}

function headers(protocol, io) {
  return protocol === 'gemini' ? { 'x-goog-api-key': io.apiKey }
    : { Authorization: `${protocol === 'fal' ? 'Key' : 'Bearer'} ${io.apiKey}` }
}

function post(io, path, auth, body) {
  return io.json(path, {
    method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal: io.signal,
  })
}

function data64(ref) {
  return Buffer.from(ref.data).toString('base64')
}

function dimensions(size) {
  if (!size || size === 'auto') return null
  const match = /^(\d{1,5})x(\d{1,5})$/.exec(size)
  if (!match || !+match[1] || !+match[2]) throw new Error('Expected size WIDTHxHEIGHT or auto')
  return { width: +match[1], height: +match[2] }
}

function ratio({ width, height }) {
  let a = width, b = height
  while (b) [a, b] = [b, a % b]
  return `${width / a}:${height / a}`
}

async function gemini(input, io, size) {
  const id = segment(input.model.replace(/^models\//, ''))
  const imageConfig = {}
  if (input.aspect_ratio || size) imageConfig.aspectRatio = input.aspect_ratio || ratio(size)
  if (input.resolution) imageConfig.imageSize = input.resolution
  const parts = [{ text: input.prompt }, ...input.references.map(ref => ({
    inlineData: { mimeType: ref.mime, data: data64(ref) },
  }))]
  const config = { ...input.extra, responseModalities: ['TEXT', 'IMAGE'] }
  if (Object.keys(imageConfig).length) config.imageConfig = imageConfig
  const response = await post(io, `/models/${id}:generateContent`, headers('gemini', io), {
    contents: [{ role: 'user', parts }], generationConfig: config,
  })
  for (const candidate of response?.candidates ?? []) {
    for (const part of candidate.content?.parts ?? []) {
      const file = part.inlineData ?? part.inline_data
      if (!part.thought && file?.data && /^image\//.test(file.mimeType ?? file.mime_type)) return io.image(file.data)
    }
  }
  const cause = response?.promptFeedback?.blockReason ?? response?.candidates?.[0]?.finishReason
  throw new Error(`Gemini returned no image (${String(cause ?? 'no image part').slice(0, 80)})`)
}

const imageFields = ['image', 'images', 'input_image', 'input_images', 'image_input', 'image_url', 'image_urls']
const reserved = [...imageFields, 'image_size', 'width', 'height', 'num_images', 'num_outputs',
  'candidateCount', 'imageConfig', 'responseModalities', 'responseFormat', 'sync_mode']

function predictionBody(protocol, input, size) {
  const options = input.spec?.options ?? {}
  const body = { ...input.extra, prompt: input.prompt }
  if (input.references.length) {
    const field = options.imageField ?? (protocol === 'fal' ? 'image_url' : 'image')
    if (!imageFields.includes(field)) throw new Error('Unsupported options.imageField')
    const multiple = options.multiple ?? field.endsWith('s')
    if (!multiple && input.references.length !== 1) throw new Error(`${field} accepts only one reference image`)
    const refs = input.references.map(ref => `data:${ref.mime};base64,${data64(ref)}`)
    body[field] = multiple ? refs : refs[0]
  } else if (options.requiresImage) throw new Error('This endpoint requires a reference image')
  if (input.aspect_ratio) body.aspect_ratio = input.aspect_ratio
  else if (size) {
    const mode = options.sizeMode ?? (protocol === 'fal' ? 'image_size' : 'aspect_ratio')
    if (mode === 'image_size') body.image_size = size
    else if (mode === 'dimensions') Object.assign(body, size)
    else if (mode === 'aspect_ratio') body.aspect_ratio = ratio(size)
    else throw new Error('Unsupported options.sizeMode')
  }
  if (input.resolution) body.resolution = input.resolution
  return body
}

function firstImage(io, output, protocol) {
  const item = Array.isArray(output) ? output[0] : output?.images?.[0] ?? output?.image ?? output
  const source = item?.url ?? item
  if (typeof source !== 'string' || !source) throw new Error(`${protocol} returned no image`)
  return io.image(source)
}

async function prediction(protocol, input, io, size) {
  const id = endpoint(protocol, input.model)
  const auth = headers(protocol, io)
  const body = predictionBody(protocol, input, size)
  const fal = protocol === 'fal'
  const version = input.spec?.options?.version
  const submit = fal ? `/${id}` : version ? '/predictions' : `/models/${id}/predictions`
  const payload = fal ? body : { input: body, ...(version ? { version: segment(version) } : {}) }
  let job = await post(io, submit, auth, payload)
  // fal endpoints may include a subpath, but all queue operations use owner/app.
  const root = fal ? `/${id.split('/').slice(0, 2).join('/')}/requests` : '/predictions'
  const path = `${root}/${segment(fal ? job?.request_id : job?.id)}`
  const statusPath = fal ? `${path}/status` : path
  let finished = false
  try {
    for (let n = 0; ; n++) {
      io.signal?.throwIfAborted()
      const state = job?.status
      if (job?.error || job?.error_type || ['failed', 'canceled', 'aborted', 'FAILED', 'CANCELLED'].includes(state)) {
        finished = true
        throw new Error(`${protocol} task failed (${job?.error_type || state || 'error'})`)
      }
      if (state === (fal ? 'COMPLETED' : 'succeeded')) {
        finished = true
        const output = fal ? await io.json(path, { headers: auth, signal: io.signal }) : job.output
        return firstImage(io, output, protocol)
      }
      const pending = fal ? ['IN_QUEUE', 'IN_PROGRESS'] : ['starting', 'processing']
      if (!pending.includes(state) && !(fal && n === 0 && !state)) throw new Error(`${protocol} invalid job status`)
      if (n >= 240) throw new Error(`${protocol} polling limit exceeded`)
      await io.wait(1500)
      io.signal?.throwIfAborted()
      job = await io.json(statusPath, { headers: auth, signal: io.signal })
    }
  } finally {
    if (!finished) {
      try {
        await io.json(`${path}/cancel`, {
          method: fal ? 'PUT' : 'POST', headers: auth, signal: AbortSignal.timeout(3000),
        })
      } catch { /* Preserve the original timeout, cancellation or transport failure. */ }
    }
  }
}

export async function generateNative(p, input, io) {
  io.signal?.throwIfAborted()
  if (input.background === 'transparent' || (input.quality && input.quality !== 'auto')) {
    throw new Error(`${p.protocol}: omit transparent_background and use quality=auto`)
  }
  if (input.references.length && input.spec?.edit === false) throw new Error('This model does not support image editing')
  for (const key of Object.keys(input.extra ?? {})) {
    if (!isExtraKey(key) || reserved.includes(key)) {
      throw new Error(`Reserved native parameter: ${key}`)
    }
  }
  const size = dimensions(input.size)
  if (p.protocol === 'gemini') return gemini(input, io, size)
  if (p.protocol === 'replicate' || p.protocol === 'fal') return prediction(p.protocol, input, io, size)
  throw new Error('Unknown native protocol')
}

async function listGemini(io) {
  const models = new Map()
  let token
  for (let page = 0; page < 5; page++) {
    const path = `/models?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`
    const result = await io.json(path, { headers: headers('gemini', io), signal: io.signal })
    if (!Array.isArray(result?.models)) throw new Error('Invalid Gemini model catalog')
    for (const model of result.models) {
      if (typeof model?.name !== 'string') continue
      const id = model.name.replace(/^models\//, '')
      if (!/^gemini-[\w.-]*\bimage(?:$|-)/i.test(id)) continue
      if (model.supportedGenerationMethods && !model.supportedGenerationMethods.includes('generateContent')) continue
      models.set(id, { id: segment(id), edit: true })
    }
    token = result.nextPageToken
    if (!token) break
  }
  return [...models.values()]
}

// Map only well-known fields. A schema is not an executable request template.
function describe(spec, document, schema) {
  if (!schema) return spec
  const fields = schema.properties ?? {}
  const options = { ...spec.options }
  const imageField = options.imageField ?? imageFields.find(key => Object.hasOwn(fields, key))
  if (imageField) {
    options.imageField = imageField
    options.multiple ??= fields[imageField]?.type === 'array' || imageField.endsWith('s')
    options.requiresImage ??= !!schema.required?.includes(imageField)
  }
  if (fields.aspect_ratio) options.sizeMode ??= 'aspect_ratio'
  else if (fields.image_size) options.sizeMode ??= 'image_size'
  else if (fields.width && fields.height) options.sizeMode ??= 'dimensions'
  return { ...spec, edit: spec.edit ?? !!imageField, options,
    extraSchema: spec.extraSchema ?? importExtraSchema(document, schema, reserved) }
}

async function discoverReplicate(specs, io) {
  const models = []
  for (const spec of specs.values()) {
    const version = spec.options?.version
    const path = `/models/${spec.id}${version ? `/versions/${segment(version)}` : ''}`
    const model = await io.json(path, { headers: headers('replicate', io), signal: io.signal })
    const doc = (version ? model : model?.latest_version)?.openapi_schema
    models.push(describe(spec, doc, doc?.components?.schemas?.Input))
  }
  return models
}

async function discoverFal(p, specs, io) {
  const models = []
  const ids = [...specs.keys()]
  const official = p.baseURL.replace(/\/+$/, '') === 'https://queue.fal.run'
  for (let i = 0; i < ids.length; i += 5) {
    const query = new URLSearchParams({ expand: 'openapi-3.0' })
    for (const id of ids.slice(i, i + 5)) query.append('endpoint_id', id)
    const result = official ? await io.falModels(query.toString())
      : await io.json(`/v1/models?${query}`, { signal: io.signal })
    if (!Array.isArray(result?.models)) throw new Error('Invalid fal model catalog')
    for (const row of result.models) {
      const spec = specs.get(row?.endpoint_id)
      if (!spec) continue
      const doc = row.openapi
      const schema = doc?.paths?.[`/${spec.id}`]?.post?.requestBody?.content?.['application/json']?.schema
      const definitions = doc?.components?.schemas ?? {}
      const ref = /^#\/components\/schemas\/([\w.-]+)$/.exec(schema?.$ref)?.[1]
      const input = ref && Object.hasOwn(definitions, ref) ? definitions[ref] : schema ?? definitions.Input
      models.push(describe(spec, doc, input))
    }
  }
  return models
}

export async function discoverNative(p, io) {
  io.signal?.throwIfAborted()
  if (p.protocol === 'gemini') return listGemini(io)
  const specs = new Map()
  if (p.model) specs.set(endpoint(p.protocol, p.model), { id: p.model })
  for (const spec of p.models ?? []) specs.set(endpoint(p.protocol, spec.id), spec)
  if (!specs.size) throw new Error(`Configure at least one ${p.protocol} image model ID`)
  if (p.protocol === 'replicate') return discoverReplicate(specs, io)
  if (p.protocol === 'fal') return discoverFal(p, specs, io)
  throw new Error('Unknown native protocol')
}
