import path from 'node:path'

export const DEFAULTS = Object.freeze({
  baseURL: 'http://127.0.0.1:8317/v1',
  apiKeyEnv: 'CPA_API_KEY',
  model: 'gpt-image-2',
  saveDirectory: 'generated_images',
  timeoutMs: 300000,
})

const CONFIG_KEYS = new Set(Object.keys(DEFAULTS))

/** Normalize an OpenAI-compatible API root to a bare .../v1 URL. */
export function normalizeBaseURL(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new TypeError('image-generation config: baseURL must be a non-empty string')
  }
  let url
  try {
    url = new URL(raw.trim())
  } catch {
    throw new TypeError(`image-generation config: baseURL is not a valid URL: ${raw}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TypeError('image-generation config: baseURL must use http or https')
  }
  url.search = ''
  url.hash = ''
  let pathname = url.pathname.replace(/\/+$/u, '')
  if (!pathname.endsWith('/v1')) pathname += '/v1'
  url.pathname = pathname
  return url.toString().replace(/\/$/u, '')
}

/** URLs used by the standalone Images API (never the Responses hosted tool). */
export function imageApiUrl(baseURL, operation) {
  if (operation !== 'generations' && operation !== 'edits') {
    throw new TypeError(`unknown Images API operation: ${operation}`)
  }
  return `${baseURL}/images/${operation}`
}

function normalizeSaveDirectory(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    throw new TypeError('image-generation config: saveDirectory must be a non-empty relative path')
  }
  const cleaned = raw.trim().replace(/\\/gu, '/').replace(/\/+/gu, '/')
  if (cleaned.startsWith('/') || /^[A-Za-z]:/u.test(cleaned)) {
    throw new TypeError('image-generation config: saveDirectory must stay inside the session workspace')
  }
  const parts = cleaned.split('/').filter(part => part !== '' && part !== '.')
  if (parts.length === 0 || parts.includes('..')) {
    throw new TypeError('image-generation config: saveDirectory must stay inside the session workspace')
  }
  return parts.join('/')
}

/** Validate the row config once and fill safe defaults. */
export function normalizeConfig(input) {
  if (input === null || input === undefined) input = {}
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('image-generation config must be an object')
  }
  for (const key of Object.keys(input)) {
    if (!CONFIG_KEYS.has(key)) {
      throw new TypeError(`image-generation config: unknown option "${key}"`)
    }
  }

  const baseURL = normalizeBaseURL(input.baseURL ?? DEFAULTS.baseURL)
  const apiKeyEnv = input.apiKeyEnv ?? DEFAULTS.apiKeyEnv
  if (typeof apiKeyEnv !== 'string' || apiKeyEnv.trim().length === 0) {
    throw new TypeError('image-generation config: apiKeyEnv must be a non-empty credential name')
  }
  const model = input.model ?? DEFAULTS.model
  if (typeof model !== 'string' || model.trim().length === 0) {
    throw new TypeError('image-generation config: model must be a non-empty string')
  }
  const saveDirectory = normalizeSaveDirectory(input.saveDirectory ?? DEFAULTS.saveDirectory)
  const timeoutMs = input.timeoutMs ?? DEFAULTS.timeoutMs
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 3600000) {
    throw new TypeError('image-generation config: timeoutMs must be an integer from 1000 to 3600000')
  }
  return {
    baseURL,
    apiKeyEnv: apiKeyEnv.trim(),
    model: model.trim(),
    saveDirectory,
    timeoutMs,
  }
}

/** Return a display directory and its path segments for safe workspace-relative joining. */
export function saveDirectoryParts(saveDirectory) {
  return path.normalize(saveDirectory).split(/[\\/]+/u).filter(Boolean)
}
