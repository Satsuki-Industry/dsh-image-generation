export const MAX_REFERENCE_IMAGES = 5
export const MAX_REFERENCE_IMAGE_BYTES = 20 * 1024 * 1024
export const MAX_GENERATED_IMAGE_BYTES = 32 * 1024 * 1024
export const SIZES = Object.freeze(['auto', '1024x1024', '1536x1024', '1024x1536'])
export const QUALITIES = Object.freeze(['auto', 'low', 'medium', 'high'])
export const EDIT_REFERENCE_MEDIA_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp'])
export const SUPPORTED_IMAGE_MEDIA_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

const EXTENSION_TO_MEDIA_TYPE = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
])

const MEDIA_TYPE_TO_EXTENSION = new Map([
  ['image/png', 'png'],
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['image/gif', 'gif'],
])

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function startsWithBytes(data, expected, offset = 0) {
  if (data.length < offset + expected.length) return false
  for (let index = 0; index < expected.length; index += 1) {
    if (data[offset + index] !== expected[index]) return false
  }
  return true
}

function startsWithAscii(data, text, offset = 0) {
  if (data.length < offset + text.length) return false
  for (let index = 0; index < text.length; index += 1) {
    if (data[offset + index] !== text.charCodeAt(index)) return false
  }
  return true
}

/** Identify a supported image from its signature. */
export function sniffImageMediaType(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (startsWithBytes(data, PNG_SIGNATURE)) return 'image/png'
  if (startsWithBytes(data, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWithAscii(data, 'GIF87a') || startsWithAscii(data, 'GIF89a')) return 'image/gif'
  if (startsWithAscii(data, 'RIFF') && startsWithAscii(data, 'WEBP', 8)) return 'image/webp'
  return undefined
}

export function extensionForMediaType(mediaType) {
  return MEDIA_TYPE_TO_EXTENSION.get(mediaType)
}

export function mediaTypeForExtension(extension) {
  return EXTENSION_TO_MEDIA_TYPE.get(extension.toLowerCase())
}

export function isEditReferenceMediaType(mediaType) {
  return EDIT_REFERENCE_MEDIA_TYPES.includes(mediaType)
}

/** Decode one Images API base64 payload and verify it is a non-empty supported image. */
export function decodeGeneratedImage(base64) {
  if (typeof base64 !== 'string') throw new Error('image endpoint returned no base64 image data')
  const compact = base64.trim().replace(/\s+/gu, '')
  if (compact.length === 0) throw new Error('image endpoint returned an empty base64 image payload')
  const maxBase64Length = Math.ceil(MAX_GENERATED_IMAGE_BYTES / 3) * 4
  if (compact.length > maxBase64Length) {
    throw new Error(`generated image exceeds the ${MAX_GENERATED_IMAGE_BYTES / (1024 * 1024)} MiB limit`)
  }
  if (compact.length % 4 === 1 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(compact)) {
    throw new Error('image endpoint returned malformed base64 image data')
  }
  const bytes = Buffer.from(compact, 'base64')
  if (bytes.length === 0) throw new Error('image endpoint returned an empty image')
  if (bytes.length > MAX_GENERATED_IMAGE_BYTES) {
    throw new Error(`generated image exceeds the ${MAX_GENERATED_IMAGE_BYTES / (1024 * 1024)} MiB limit`)
  }
  const mediaType = sniffImageMediaType(bytes)
  if (mediaType === undefined) {
    throw new Error('image endpoint returned bytes that are not a supported PNG/JPEG/WebP/GIF image')
  }
  return { bytes, mediaType }
}

function truncate(text, limit) {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`
}

/** Pull the most useful short message out of a CPA/OpenAI error body. */
export function extractErrorMessage(rawBody, statusText = '') {
  const raw = String(rawBody ?? '').trim()
  if (raw.length > 0) {
    try {
      const parsed = JSON.parse(raw)
      if (typeof parsed === 'string' && parsed.trim().length > 0) return truncate(parsed.trim(), 1200)
      if (parsed !== null && typeof parsed === 'object') {
        const candidates = [
          parsed.error?.message,
          typeof parsed.error === 'string' ? parsed.error : undefined,
          parsed.message,
          typeof parsed.detail === 'string' ? parsed.detail : parsed.detail?.message,
        ]
        for (const candidate of candidates) {
          if (typeof candidate === 'string' && candidate.trim().length > 0) {
            return truncate(candidate.trim(), 1200)
          }
        }
      }
    } catch {
      // Fall through to the plain-text body.
    }
    return truncate(raw, 1200)
  }
  return statusText ? truncate(String(statusText), 200) : 'no error detail'
}

function safeFilename(name, fallback) {
  const leaf = String(name ?? '').split(/[\\/]/u).pop() ?? ''
  const cleaned = leaf.replace(/[\u0000-\u001f\u007f"\\]/gu, '_').replace(/\s+/gu, ' ').trim()
  return cleaned.length > 0 ? cleaned : fallback
}

/**
 * Call the standalone CPA/OpenAI-compatible Images API.
 * No references => POST /images/generations JSON.
 * One or more references => POST /images/edits multipart (image or image[]).
 */
export async function requestImages(options) {
  const {
    baseURL,
    apiKey,
    model,
    prompt,
    size = 'auto',
    quality = 'auto',
    background = 'opaque',
    references = [],
    signal,
    fetchImpl = globalThis.fetch,
  } = options
  if (typeof fetchImpl !== 'function') throw new Error('this Node runtime has no fetch implementation')
  if (typeof apiKey !== 'string' || apiKey.trim().length === 0) throw new Error('image API key is empty')
  if (!Array.isArray(references) || references.length > MAX_REFERENCE_IMAGES) {
    throw new Error(`at most ${MAX_REFERENCE_IMAGES} reference images are accepted`)
  }

  const headers = {
    Authorization: `Bearer ${apiKey.trim()}`,
    Accept: 'application/json',
  }
  let url
  let init

  if (references.length === 0) {
    const payload = { ...options.extra, model, prompt, size, quality, background }
    if (options.minimal) {
      if (size === 'auto') delete payload.size
      if (quality === 'auto') delete payload.quality
      if (background === 'opaque') delete payload.background
    }
    url = `${baseURL}/images/generations`
    headers['Content-Type'] = 'application/json'
    init = { method: 'POST', headers, body: JSON.stringify(payload), signal }
  } else {
    const form = new FormData()
    form.append('model', model)
    form.append('prompt', prompt)
    // Match the already-tested CPA client: auto size/quality are omitted on edits.
    if (size && size !== 'auto') form.append('size', size)
    if (quality && quality !== 'auto') form.append('quality', quality)
    if (background != null && !(options.minimal && background === 'opaque')) form.append('background', background)
    for (const [key,value] of Object.entries(options.extra ?? {})) {
      for (const item of [].concat(value)) form.append(key, String(item))
    }
    const fieldName = references.length === 1 ? 'image' : 'image[]'
    for (const reference of references) {
      if (!reference || !(reference.data instanceof Uint8Array)) {
        throw new Error('a reference image has no byte payload')
      }
      const fallback = `image.${extensionForMediaType(reference.mime) ?? 'bin'}`
      const blob = new Blob([reference.data], { type: reference.mime })
      form.append(fieldName, blob, safeFilename(reference.name, fallback))
    }
    url = `${baseURL}/images/edits`
    init = { method: 'POST', headers, body: form, signal }
  }

  if (options.io) {
    const document = await options.io.json(url.slice(baseURL.length),init)
    const item = document?.data?.[0]
    return options.io.image(item?.b64_json || item?.url)
  }
  let response
  try {
    response = await fetchImpl(url, init)
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`image request failed before an HTTP response: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }

  let raw
  try {
    raw = await response.text()
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error(`image response could not be read: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
  }

  if (!response.ok) {
    throw new Error(`image request failed (HTTP ${response.status}): ${extractErrorMessage(raw, response.statusText)}`)
  }

  let document
  try {
    document = JSON.parse(raw)
  } catch {
    throw new Error(`image endpoint returned invalid JSON (HTTP ${response.status}): ${truncate(raw.trim(), 240)}`)
  }
  const first = Array.isArray(document?.data) ? document.data[0] : undefined
  if (!first || typeof first.b64_json !== 'string' || first.b64_json.trim().length === 0) {
    throw new Error('image endpoint returned no base64 image data (data[0].b64_json is missing)')
  }
  const decoded = decodeGeneratedImage(first.b64_json)
  return { ...decoded, document }
}
