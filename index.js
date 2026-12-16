/**
 * image_gen: a native DeepSeek Harness tool backed by the standalone CPA /
 * OpenAI-compatible Images API.
 *
 * This follows the architecture of openai/codex's image-generation extension:
 * the chat model calls an ordinary tool, the tool calls Images (not the
 * Responses hosted image_generation tool), saves the result as a workspace
 * artifact, and returns the image itself so the model can inspect it.
 */

import { lstat, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { normalizeConfig, saveDirectoryParts } from './src/config.js'
import {
  EDIT_REFERENCE_MEDIA_TYPES,
  MAX_REFERENCE_IMAGE_BYTES,
  MAX_REFERENCE_IMAGES,
  QUALITIES,
  SIZES,
  extensionForMediaType,
  isEditReferenceMediaType,
  mediaTypeForExtension,
  sniffImageMediaType,
} from './src/image-api.js'
import { Config, createRoute, readProviders } from './src/providers.js'
import { importSchema } from './src/custom.js'
export { Config }
import { collectRecentImageRefs } from './src/references.js'

export const name = 'image-generation'
export const inject = ['tools', 'fs', 'attachments', 'credentials']

const OUTPUT_IMAGE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    attachmentId: { type: 'string' },
    mediaType: { type: 'string', enum: [...EDIT_REFERENCE_MEDIA_TYPES, 'image/gif'] },
    bytes: { type: 'integer' },
    width: { type: 'integer' },
    height: { type: 'integer' },
    name: { type: 'string' },
    originalDimensions: {
      type: 'object',
      additionalProperties: false,
      properties: {
        width: { type: 'integer' },
        height: { type: 'integer' },
      },
      required: ['width', 'height'],
    },
  },
  required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    path: { oneOf: [{ type: 'string' }, { type: 'null' }] },
    saveError: { type: 'string' },
    provider: { type: 'string' },
    image: OUTPUT_IMAGE_SCHEMA,
    model: { type: 'string' },
    requestedSize: { type: 'string', enum: [...SIZES] },
    requestedQuality: { type: 'string', enum: [...QUALITIES] },
    edited: { type: 'boolean' },
    inputImages: { type: 'integer' },
  },
  required: ['path', 'image', 'model', 'requestedSize', 'requestedQuality', 'edited', 'inputImages'],
}

function parametersSchema(settings, models, providers) {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      prompt: {
        type: 'string',
        description: 'Detailed description of the image to generate, or of the changes to make when editing.',
      },
      referenced_image_paths: {
        type: 'array',
        items: { type: 'string' },
        description: `Up to ${MAX_REFERENCE_IMAGES} local PNG/JPEG/WebP paths to edit. Relative paths resolve against the session workspace. Omit or pass an empty array for a new image. Do not combine with num_last_images_to_include.`,
      },
      num_last_images_to_include: {
        type: 'integer',
        description: `For an edit whose target has no local path, include the last N conversation images (1-${MAX_REFERENCE_IMAGES}); N must cover every target image. Omit this field (or pass 0) when not using recent images. Do not combine with referenced_image_paths.`,
      },
      provider: {type:'string',enum:providers,description:`Destination for the prompt and any images. Default: ${settings.defaultProvider}. Do not switch providers without user consent.`},
      model: {
        type: 'string',
        ...(providers.length===1 && models.length<=24 ? {enum:models} : {}),
        description: `Image model on the selected provider. Omit to use its configured default. Use image_list_models to discover IDs.`,
      },
      aspect_ratio: {type:'string',description:'For supported providers only, e.g. 16:9. Leave size on auto.'},
      resolution: {type:'string',description:'Provider-specific resolution, e.g. 2K; omit unless supported.'},
      extra: {type:'object',additionalProperties:true,description:'Only model-specific fields permitted by image_model_info. Never include secrets or routing fields.'},
      transparent_background: {
        type: 'boolean',
        description: 'True for a transparent background or cutout; false for opaque. Defaults to false.',
      },
      size: {
        type: 'string',
        enum: [...SIZES],
        description: 'Requested canvas. The service may return different pixel dimensions; trust the reported dimensions. Defaults to auto.',
      },
      quality: {
        type: 'string',
        enum: [...QUALITIES],
        description: 'Render effort: low is fastest, high is most detailed. Defaults to auto.',
      },
    },
    required: ['prompt'],
  }
}

function describeTool(settings) {
  return `Generate or edit a still image. Default: ${settings.defaultProvider}/${settings.model}. `
    + 'Use it when the user asks for a new image, or to modify an attached or previously generated image. '
    + 'For edits, pass referenced_image_paths when every target image has a local path; '
    + 'otherwise pass num_last_images_to_include for the most recent conversation images. Never pass both. '
    + `The result is saved under ${settings.saveDirectory} in the session workspace and returned as both text and an image. `
    + 'If you have not seen a local reference image yet, inspect it with read_image first.'
}

function invalidArgument(message) {
  throw new Error(`invalid arguments: ${message}`)
}

/** Strict model-argument validation because this dependency-free bundle does not import dsh-tools. */
export function parseToolArguments(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    invalidArgument('expected an object')
  }
  const allowed = new Set([
    'prompt', 'referenced_image_paths', 'num_last_images_to_include',
    'transparent_background', 'size', 'quality', 'model', 'provider', 'aspect_ratio', 'resolution', 'extra',
  ])
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) invalidArgument(`unknown parameter "${key}"`)
  }
  if (typeof raw.prompt !== 'string' || raw.prompt.trim().length === 0) {
    invalidArgument('prompt must be a non-empty string')
  }

  let referencedPaths = []
  if (raw.referenced_image_paths !== undefined && raw.referenced_image_paths !== null) {
    if (!Array.isArray(raw.referenced_image_paths)) {
      invalidArgument('referenced_image_paths must be an array of strings')
    }
    if (raw.referenced_image_paths.length > MAX_REFERENCE_IMAGES) {
      invalidArgument(`referenced_image_paths accepts at most ${MAX_REFERENCE_IMAGES} paths`)
    }
    referencedPaths = raw.referenced_image_paths.map((value, index) => {
      if (typeof value !== 'string' || value.trim().length === 0) {
        invalidArgument(`referenced_image_paths[${index}] must be a non-empty string`)
      }
      return value.trim()
    })
  }

  let lastImages = null
  // Some OpenAI-compatible models materialize optional integers as 0 (or null).
  // Treat those as "not requested" rather than rejecting an otherwise valid call.
  if (raw.num_last_images_to_include !== undefined && raw.num_last_images_to_include !== null && raw.num_last_images_to_include !== 0) {
    const value = raw.num_last_images_to_include
    if (!Number.isInteger(value) || value < 1 || value > MAX_REFERENCE_IMAGES) {
      invalidArgument(`num_last_images_to_include must be an integer from 1 to ${MAX_REFERENCE_IMAGES}`)
    }
    lastImages = value
  }
  if (referencedPaths.length > 0 && lastImages !== null) {
    invalidArgument('provide only one of referenced_image_paths or num_last_images_to_include')
  }

  const transparentBackground = raw.transparent_background ?? false
  if (typeof transparentBackground !== 'boolean') {
    invalidArgument('transparent_background must be a boolean')
  }
  const size = raw.size ?? 'auto'
  if (!SIZES.includes(size)) {
    invalidArgument(`size must be one of ${SIZES.join(', ')}`)
  }
  const quality = raw.quality ?? 'auto'
  if (!QUALITIES.includes(quality)) {
    invalidArgument(`quality must be one of ${QUALITIES.join(', ')}`)
  }
  let model = null
  if (raw.model !== undefined && raw.model !== null) {
    if (typeof raw.model !== 'string') {
      invalidArgument('model must be a string')
    }
    if (raw.model.trim().length > 0) model = raw.model.trim()
  }

  for (const key of ['provider','aspect_ratio','resolution']) {
    if (raw[key]!=null && typeof raw[key]!=='string') invalidArgument(`${key} must be a string`)
  }
  if (raw.aspect_ratio && (!/^\d{1,3}:\d{1,3}$/.test(raw.aspect_ratio) || size!=='auto')) invalidArgument('use aspect_ratio W:H with size auto')
  if (raw.resolution && !/^[a-z0-9_.-]{1,20}$/i.test(raw.resolution)) invalidArgument('invalid resolution')
  return {
    ...(raw.provider ? {provider:raw.provider} : {}),
    ...(raw.aspect_ratio ? {aspect_ratio:raw.aspect_ratio} : {}),
    ...(raw.resolution ? {resolution:raw.resolution} : {}),
    ...(raw.extra!=null ? {extra:raw.extra} : {}),
    prompt: raw.prompt.trim(),
    referencedPaths,
    lastImages,
    transparentBackground,
    size,
    quality,
    model,
  }
}

function getService(ctx, serviceName) {
  let fromGetter
  try {
    fromGetter = typeof ctx.get === 'function' ? ctx.get(serviceName) : undefined
  } catch {
    fromGetter = undefined
  }
  return fromGetter ?? ctx[serviceName]
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error)
}

async function resolveWorkingDirectory(ctx, exec) {
  const workingDirectory = getService(ctx, 'workingDirectory')
  if (exec.agent && workingDirectory && typeof workingDirectory.ensure === 'function') {
    const cwd = await workingDirectory.ensure(exec.agent, exec.signal)
    if (typeof cwd === 'string' && cwd.length > 0) return cwd
  }
  if (typeof exec.agent?.session?.header?.cwd === 'string') return exec.agent.session.header.cwd
  return process.cwd()
}

async function resolveApiKey(ctx, apiKeyEnv) {
  const credentials = getService(ctx, 'credentials')
  if (!credentials || typeof credentials.resolve !== 'function') {
    throw new Error(`cannot resolve credential "${apiKeyEnv}": the DSH credentials service is unavailable`)
  }
  const resolved = await credentials.resolve(apiKeyEnv)
  const value = typeof resolved === 'string' ? resolved : resolved?.value
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`credential "${apiKeyEnv}" is not configured; set it in DSH or change apiKeyEnv in the image-generation plugin config`)
  }
  return value.trim()
}

async function readReferencedPaths(ctx, exec, paths) {
  const fs = getService(ctx, 'fs')
  if (!fs) throw new Error('the DSH filesystem service is unavailable')
  const cwd = await resolveWorkingDirectory(ctx, exec)
  const references = []
  for (let index = 0; index < paths.length; index += 1) {
    const rawPath = paths[index]
    const label = `referenced_image_paths[${index}] (${rawPath})`
    if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(rawPath) || rawPath.toLowerCase().startsWith('data:')) {
      throw new Error(`${label} is a URL; only local files are supported`)
    }
    const extension = path.extname(rawPath).toLowerCase()
    const declared = mediaTypeForExtension(extension)
    if (!declared || !isEditReferenceMediaType(declared)) {
      throw new Error(`${label} must have a .png, .jpg, .jpeg, or .webp extension`)
    }
    let target
    try {
      target = await fs.resolve(rawPath, { cwd, signal: exec.signal })
    } catch (error) {
      throw new Error(`cannot resolve ${label}: ${errorText(error)}`)
    }
    const info = await fs.stat(target, exec.signal)
    if (!info) throw new Error(`${label} is not a readable file`)
    if (info.type !== 'file') throw new Error(`${label} is not a regular file`)
    if (info.size !== undefined && info.size > MAX_REFERENCE_IMAGE_BYTES) {
      throw new Error(`${label} exceeds the ${MAX_REFERENCE_IMAGE_BYTES / (1024 * 1024)} MiB reference-image limit`)
    }
    const data = await fs.readBytes(target, exec.signal, MAX_REFERENCE_IMAGE_BYTES)
    const actual = sniffImageMediaType(data)
    if (!actual) throw new Error(`${label} is not a supported PNG/JPEG/WebP image`)
    if (actual !== declared) {
      throw new Error(`${label} has a ${extension} extension, but its bytes are ${actual}`)
    }
    if (!isEditReferenceMediaType(actual)) {
      throw new Error(`${label} uses ${actual}; image edits accept PNG, JPEG, or WebP only`)
    }
    references.push({ name: path.basename(rawPath), mime: actual, data })
  }
  return references
}

async function readRecentReferenceImages(ctx, exec, count) {
  const session = exec.agent?.session
  if (!session || typeof session.deriveMessages !== 'function') {
    throw new Error('num_last_images_to_include requires an owning agent session with conversation history')
  }
  const attachments = getService(ctx, 'attachments')
  if (!attachments || typeof attachments.readImage !== 'function') {
    throw new Error('the DSH attachment service is unavailable')
  }
  const refs = collectRecentImageRefs(session.deriveMessages(), count)
  const references = []
  for (let index = 0; index < refs.length; index += 1) {
    const ref = refs[index]
    if (!isEditReferenceMediaType(ref.mediaType)) {
      throw new Error(`conversation image ${index + 1} uses ${ref.mediaType}; image edits accept PNG, JPEG, or WebP only`)
    }
    const stored = await attachments.readImage(ref, exec.signal)
    const data = stored?.data
    if (!(data instanceof Uint8Array)) throw new Error(`conversation image ${index + 1} has no readable bytes`)
    const mediaType = sniffImageMediaType(data) ?? ref.mediaType
    if (!isEditReferenceMediaType(mediaType)) {
      throw new Error(`conversation image ${index + 1} uses ${mediaType}; image edits accept PNG, JPEG, or WebP only`)
    }
    references.push({
      name: `conversation-${index + 1}.${extensionForMediaType(mediaType) ?? 'png'}`,
      mime: mediaType,
      data,
    })
  }
  return references
}

function safePathSegment(value, fallback) {
  const cleaned = String(value ?? '')
    .replace(/[^A-Za-z0-9_-]/gu, '_')
    .replace(/^_+|_+$/gu, '')
    .slice(0, 96)
  return cleaned.length > 0 ? cleaned : fallback
}

async function saveGeneratedImage(ctx, exec, bytes, mediaType, settings, sandboxPolicy) {
  try {
    const fs = getService(ctx, 'fs')
    if (!fs) return { path: null, error: 'the DSH filesystem service is unavailable' }
    const cwd = await resolveWorkingDirectory(ctx, exec)
    const sessionPart = safePathSegment(exec.agent?.session?.id, 'standalone')
    let directory = cwd
    for (const part of [...saveDirectoryParts(settings.saveDirectory),sessionPart]) {
      directory=path.join(directory,part)
      try { await mkdir(directory) } catch (e) { if (e.code!=='EEXIST') throw e }
      if (!(await lstat(directory)).isDirectory()) throw new Error('Output directory is not a physical directory')
    }
    const extension = extensionForMediaType(mediaType) ?? 'png'
    const stem = safePathSegment(exec.callId, `image-${Date.now()}`)
    for (let index = 0; index < 1000; index += 1) {
      const filename = index === 0 ? `${stem}.${extension}` : `${stem}-${index + 1}.${extension}`
      const absolutePath = path.join(directory, filename)
      try {
        const target = await fs.resolve(absolutePath, { cwd, signal: exec.signal })
        if (await fs.stat(target, exec.signal)) continue
        await fs.writeBytes(target, bytes, { kind: 'createIfAbsent' }, exec.signal, sandboxPolicy)
        return { path: fs.processPath(target) ?? absolutePath }
      } catch (error) {
        if (error && (error.code === 'FS_STALE_VERSION' || error.code === 'FS_ALREADY_EXISTS' || error.code === 'FS_NOT_OBSERVED')) {
          continue
        }
        return { path: null, error: `could not save generated image: ${errorText(error)}` }
      }
    }
    return { path: null, error: 'could not save generated image: no unused filename was available' }
  } catch (error) {
    return { path: null, error: `could not save generated image: ${errorText(error)}` }
  }
}

function imageRefValue(ref) {
  const value = {
    attachmentId: ref.attachmentId,
    mediaType: ref.mediaType,
    bytes: ref.bytes,
    width: ref.width,
    height: ref.height,
  }
  if (typeof ref.name === 'string') value.name = ref.name
  if (ref.originalDimensions !== undefined) {
    value.originalDimensions = {
      width: ref.originalDimensions.width,
      height: ref.originalDimensions.height,
    }
  }
  return value
}

export function formatGeneratedImageText(value) {
  const lines = []
  if (typeof value.path === 'string') {
    lines.push(`Generated image saved to: ${value.path}`)
  } else {
    lines.push(`Generated image could not be saved to the workspace${value.saveError ? `: ${value.saveError}` : '.'}`)
  }
  lines.push(`Image: ${value.image.mediaType}, ${value.image.width}x${value.image.height} px, ${value.image.bytes} bytes`)
  const action = value.edited
    ? `edited with ${value.inputImages} reference image${value.inputImages === 1 ? '' : 's'}`
    : 'new image'
  lines.push(`Provider: ${value.provider}; Model: ${value.model}; requested size: ${value.requestedSize}; quality: ${value.requestedQuality}; ${action}.`)
  const actual = value.image.originalDimensions ?? { width: value.image.width, height: value.image.height }
  if (value.requestedSize !== 'auto' && `${actual.width}x${actual.height}` !== value.requestedSize) {
    lines.push(`Note: requested ${value.requestedSize}, but the backend returned ${actual.width}x${actual.height}; use the reported dimensions.`)
  }
  lines.push('The generated image is already shown to the user; do not render it again in the final response unless asked.')
  if (typeof value.path === 'string') {
    lines.push('To edit this result again, pass its saved path in referenced_image_paths.')
  } else {
    lines.push('To edit this result again, pass num_last_images_to_include: 1.')
  }
  return lines.join('\n')
}

/** Build the ToolDefinition. Exported for offline tests with a fake host context. */
export function buildImageGenTool(ctx, settings, gateway = createGateway(ctx,settings,'')) {
  const primary=gateway.route()
  const defaults={...settings,defaultProvider:primary.p.id,model:primary.p.model}
  return {
    name: 'image_gen',
    description: describeTool(defaults),
    parameters: parametersSchema(defaults, primary.models(), [...gateway.routes.keys()]),
    output: {
      schema: OUTPUT_SCHEMA,
      render(_args, value) {
        return [
          { type: 'text', text: formatGeneratedImageText(value) },
          { type: 'image', attachment: value.image },
        ]
      },
      presentationMeta(_args, value) {
        return {
          path: value.path,
          width: value.image.width,
          height: value.image.height,
          bytes: value.image.bytes,
          mediaType: value.image.mediaType,
          provider: value.provider,
          model: value.model,
          requestedSize: value.requestedSize,
          requestedQuality: value.requestedQuality,
          edited: value.edited,
          ...(value.saveError ? { saveError: value.saveError } : {}),
        }
      },
    },
    timeoutMs: settings.timeoutMs,
    isConcurrencySafe() {
      return true
    },
    async execute(rawArgs, exec) {
      const args = parseToolArguments(rawArgs)
      const route=gateway.route(args.provider)

      let references = []
      if (args.lastImages !== null) {
        references = await readRecentReferenceImages(ctx, exec, args.lastImages)
      } else if (args.referencedPaths.length > 0) {
        references = await readReferencedPaths(ctx, exec, args.referencedPaths)
      }

      const sandboxPolicy = getService(ctx, 'sandboxPolicy')?.resolve?.({ session: exec.agent?.session })
      if (sandboxPolicy?.mode === 'read-only') {
        throw new Error('image_gen cannot save generated images while this session is read-only; switch to workspace-write or full access first')
      }

      const signal=AbortSignal.any([exec.signal,gateway.signal,AbortSignal.timeout(settings.timeoutMs)])
      await gateway.refresh(route,signal)
      const imageModel=args.model ?? route.p.model
      const generated = await route.generate({
        model: imageModel,
        extra:args.extra, aspect_ratio:args.aspect_ratio, resolution:args.resolution,
        prompt: args.prompt,
        size: args.size,
        quality: args.quality,
        background: args.transparentBackground ? 'transparent' : 'opaque',
        references,
      },signal)

      const saved = await saveGeneratedImage(ctx, exec, generated.bytes, generated.mediaType, settings, sandboxPolicy)
      const attachments = getService(ctx, 'attachments')
      if (!attachments || typeof attachments.saveImage !== 'function') {
        throw new Error(`the DSH attachment service is unavailable${saved.path ? `; the image was saved at ${saved.path}` : ''}`)
      }
      const extension = extensionForMediaType(generated.mediaType) ?? 'png'
      const name = saved.path ? path.basename(saved.path) : `gpt-image-${Date.now()}.${extension}`
      let ref
      try {
        ref = await attachments.saveImage({ data: generated.bytes, mediaType: generated.mediaType, name })
      } catch (error) {
        throw new Error(`generated image could not be stored as a DSH attachment${saved.path ? ` (the workspace copy is at ${saved.path})` : ''}: ${errorText(error)}`)
      }
      return {
        path: saved.path,
        ...(saved.error ? { saveError: saved.error } : {}),
        image: imageRefValue(ref),
        provider: route.p.id,
        model: imageModel,
        requestedSize: args.size,
        requestedQuality: args.quality,
        edited: references.length > 0,
        inputImages: references.length,
      }
    },
    presentCall(args) {
      if (args === null || typeof args !== 'object' || Array.isArray(args)) return undefined
      const editing = (Array.isArray(args.referenced_image_paths) && args.referenced_image_paths.length > 0)
        || (typeof args.num_last_images_to_include === 'number'
          && Number.isInteger(args.num_last_images_to_include)
          && args.num_last_images_to_include >= 1
          && args.num_last_images_to_include <= MAX_REFERENCE_IMAGES)
      const prompt = typeof args.prompt === 'string' ? args.prompt.trim().slice(0, 160) : undefined
      return {
        card: 'generic',
        title: editing ? 'Edit image' : 'Generate image',
        kind: 'other',
        ...(prompt ? { rawInput: prompt } : {}),
      }
    },
  }
}

export function createGateway(ctx, settings, text, changed=()=>{}, fetchImpl) {
  const {providers,defaultProvider}=readProviders(text,settings)
  const controller=new AbortController()
  const routes=new Map([...providers].map(([id,p])=>[id,createRoute(p,ref=>resolveApiKey(ctx,ref),fetchImpl)]))
  return {
    routes, defaultProvider, signal:controller.signal, dispose:()=>controller.abort(),
    route(id=defaultProvider) {
      if (!routes.has(id)) throw new Error(`Unknown image provider. Choose: ${[...routes.keys()].join(', ')}`)
      return routes.get(id)
    },
    async refresh(route,signal) {
      const before=route.models().join('|')
      await route.refresh(signal?AbortSignal.any([signal,controller.signal]):controller.signal)
      if (routes.size===1 && before!==route.models().join('|')) changed()
    },
  }
}

function query(name,description,properties,required,run) {
  return {name,description,parameters:{type:'object',additionalProperties:false,properties,required},
    output:{schema:{type:'string'},render:(_,text)=>[{type:'text',text}]},timeoutMs:30000,
    async execute(args,exec) {
      if (!args || typeof args!=='object' || Array.isArray(args)) invalidArgument('object required')
      for (const field of required) if (!args[field]) invalidArgument(`${field} required`)
      for (const [k,v] of Object.entries(args)) if (!Object.hasOwn(properties,k) || (properties[k].type==='integer'?!Number.isSafeInteger(v):typeof v!==properties[k].type)) invalidArgument(k)
      const text=JSON.stringify(await run(args,exec))
      if (text.length>48000) throw new Error('Result too large. Narrow the provider, operation or schema.')
      return text
    }}
}

function discoveryTools(ctx,gateway) {
  const provider={type:'string',enum:[...gateway.routes.keys()]}
  return [
    query('image_list_models','List configured image providers and model IDs. Set refresh=true with one provider to test its discovery endpoint without generating an image.',
      {provider,refresh:{type:'boolean'},offset:{type:'integer'}},[],async (args,exec)=>{
        if (args.refresh && !args.provider) invalidArgument('select one provider to refresh')
        const routes=args.provider?[gateway.route(args.provider)]:[...gateway.routes.values()]
        if (args.refresh) await gateway.refresh(routes[0],exec.signal)
        const start=args.offset??0
        if (!Number.isSafeInteger(start)||start<0) invalidArgument('offset must be non-negative')
        const count=args.provider?100:5
        return {defaultProvider:gateway.defaultProvider,providers:routes.map(r=>{
          const {id,protocol,model}=r.p
          const ids=r.models()
          return {id,protocol,defaultModel:model,...r.status(),models:ids.slice(start,start+count),total:ids.length,nextOffset:start+count<ids.length?start+count:null}
        })}
      }),
    query('image_model_info','Look up permitted extra parameters and declared capabilities. Null means unknown. Refresh discovery with image_list_models if needed.',
      {provider,model:{type:'string'}},[],async args=>{
        const route=gateway.route(args.provider)
        const {id,protocol,model,custom}=route.p
        const spec=route.specs().get(args.model??model)
        if (!spec) throw new Error('Unknown model; use image_list_models with refresh=true')
        const native=['gemini','replicate','fal'].includes(protocol)
        return {provider:id,protocol,model:spec.id,edit:spec.edit??(custom?Boolean(custom.edit || /\{\{images?\}\}/.test(JSON.stringify(custom.generate.body))):null),transparent:native?false:spec.transparent??null,
          quality:native?['auto']:null, aspect_ratio:protocol==='openai-images'?false:null,
          extraSchema:spec.extraSchema??null,options:spec.options??null,...route.status()}
      }),
    query('image_import_schema','Read a public, secret-free OpenAPI or JSON Schema file inside this workspace. Returns an untrusted draft only. Review mappings in image settings; never activates a provider.',
      {file_path:{type:'string'},operationPath:{type:'string'}},['file_path'],async (args,exec)=>{
        const cwd=await resolveWorkingDirectory(ctx,exec)
        const opts={cwd,signal:exec.signal}
        const root=await ctx.fs.resolve('.',opts)
        const file=await ctx.fs.resolve(args.file_path,opts)
        if (!ctx.fs.contains(root,file) || !/\.json$/i.test(ctx.fs.processPath(file))) throw new Error('Choose a workspace JSON document')
        const bytes=await ctx.fs.readBytes(file,exec.signal,1024*1024)
        let doc
        try { doc=JSON.parse(Buffer.from(bytes).toString('utf8')) } catch { throw new Error('Invalid JSON document') }
        return importSchema(doc,args.operationPath||undefined)
      }),
  ]
}

export async function apply(ctx,rawConfig={},deps={}) {
  const {providersJson,...legacy}=rawConfig
  const settings=normalizeConfig(legacy)
  const current=()=>providersJson?.get?.()??providersJson??''
  let saved, gateway, unregister, stopped=false
  function mount() {
    if (stopped) return
    const definition=buildImageGenTool(ctx,settings,gateway)
    unregister?.()
    unregister=ctx.tools.register(definition)
  }
  async function reload() {
    const text=current()
    if (text===saved || stopped) return
    const next=createGateway(ctx,settings,text,mount,deps?.fetchImpl)
    gateway?.dispose()
    gateway=next
    saved=text
    for (const off of queries.splice(0)) off()
    for (const tool of discoveryTools(ctx,next)) queries.push(ctx.tools.register(tool))
    mount()
    try { await next.refresh(next.route()) } catch (e) { if (!next.signal.aborted) throw e }
  }
  const queries=[]
  ctx.effect(()=>()=>{
    stopped=true
    gateway?.dispose()
    unregister?.()
    for (const off of queries.splice(0)) off()
  })
  ctx.inject?.(['settings'],scope=>{scope.effect(()=>scope.settings.configure({auto:false},ctx.fiber))})
  ctx.on?.('internal/config',(fiber,next)=>{
    const raw=next()
    if (fiber===ctx.fiber) readProviders(Config(raw).providersJson.get(),settings)
    return raw
  })
  ctx.on?.('loader/volatile-update',()=>{void reload().catch(()=>ctx.logger.error('Invalid image provider settings; check provider IDs and credential bindings'))})
  await reload()
}
