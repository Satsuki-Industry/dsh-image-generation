import { extractErrorMessage } from './image-api.js'

export const DEFAULT_CATALOG_TIMEOUT_MS = 5000

const IMAGE_MODEL_PATTERNS = [
  /^gpt-image(?:$|[-_.\d])/iu,
  /^dall-e(?:$|[-_.\d])/iu,
  /^imagen(?:$|[-_.\d])/iu,
  /^flux(?:$|[-_.\d])/iu,
]

/** Whether a CPA model id names an image-generation family. */
export function isImageModelId(id) {
  return typeof id === 'string' && IMAGE_MODEL_PATTERNS.some(pattern => pattern.test(id.trim()))
}

/** Extract image-model ids from an OpenAI-compatible GET /models payload. */
export function extractImageModels(payload) {
  const rows = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload?.models)
      ? payload.models
      : Array.isArray(payload)
        ? payload
        : []
  const seen = new Set()
  const ids = []
  for (const row of rows) {
    const raw = typeof row === 'string' ? row : row?.id ?? row?.name
    if (typeof raw !== 'string') continue
    const id = raw.trim()
    if (!isImageModelId(id) || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

/**
 * Live image-model catalog backed by CPA's GET /models endpoint.
 * The configured default is always offered first, even before the first fetch
 * or when the catalog cannot be reached; other choices change only with CPA.
 */
export function createImageModelCatalog(options) {
  const {
    baseURL,
    defaultModel,
    resolveApiKey,
    fetchImpl = globalThis.fetch,
    timeoutMs = DEFAULT_CATALOG_TIMEOUT_MS,
  } = options
  let fetchedModels = []
  let loaded = false
  let lastError = null
  let inFlight = null
  const listeners = new Set()

  function choices() {
    const rest = [...new Set(fetchedModels)]
      .filter(id => id !== defaultModel)
      .sort()
    return [defaultModel, ...rest]
  }

  async function doRefresh() {
    const before = choices().join('\u0000')
    let apiKey
    try {
      apiKey = await resolveApiKey()
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      throw lastError
    }
    if (typeof fetchImpl !== 'function') throw new Error('this Node runtime has no fetch implementation')

    let response
    try {
      response = await fetchImpl(`${baseURL}/models`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: 'application/json',
        },
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      const wrapped = new Error(`could not fetch CPA image model catalog: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
      lastError = wrapped
      throw wrapped
    }

    let raw
    try {
      raw = await response.text()
    } catch (error) {
      const wrapped = new Error(`could not read CPA image model catalog response: ${error instanceof Error ? error.message : String(error)}`, { cause: error })
      lastError = wrapped
      throw wrapped
    }
    if (!response.ok) {
      const error = new Error(`could not fetch CPA image model catalog (HTTP ${response.status}): ${extractErrorMessage(raw, response.statusText)}`)
      lastError = error
      throw error
    }

    let document
    try {
      document = JSON.parse(raw)
    } catch {
      const error = new Error(`CPA model catalog returned invalid JSON (HTTP ${response.status})`)
      lastError = error
      throw error
    }
    const imageModels = extractImageModels(document)
    if (imageModels.length === 0) {
      const error = new Error(`CPA model catalog returned no image models; keeping ${choices().join(', ')}`)
      lastError = error
      throw error
    }

    fetchedModels = imageModels
    loaded = true
    lastError = null
    const after = choices().join('\u0000')
    const changed = before !== after
    if (changed) {
      for (const listener of listeners) {
        try {
          listener(choices())
        } catch {
          // A listener failure must not discard a successfully fetched catalog.
        }
      }
    }
    return { models: choices(), changed }
  }

  function refresh() {
    if (inFlight) return inFlight
    inFlight = doRefresh().finally(() => { inFlight = null })
    return inFlight
  }

  return {
    get models() {
      return choices()
    },
    get loaded() {
      return loaded
    },
    get lastError() {
      return lastError
    },
    has(id) {
      return choices().includes(id)
    },
    refresh,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}
