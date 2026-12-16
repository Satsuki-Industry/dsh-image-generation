// A small declarative dialect. Documents cannot supply code, hosts or credentials.
const types = ['string', 'integer', 'number', 'boolean']
const common = ['prompt', 'model', 'size', 'quality', 'background', 'aspect_ratio', 'resolution', 'images', 'image']
const reserved = new Set([...common, 'extra', 'provider', 'transparent_background', 'referenced_image_paths',
  'num_last_images_to_include', 'n', 'stream', 'response_format', 'output_format'].map(canonical))
const own = (v, k) => v != null && Object.hasOwn(v, k)
const record = v => v !== null && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v))
function canonical(key) { return key.toLowerCase().replace(/[-_]/g, '') }
function check(condition, message) { if (!condition) throw new Error(message) }
function keys(obj, allowed, label) {
  check(record(obj), `${label}: expected a JSON object`)
  for (const key of Object.keys(obj)) check(allowed.includes(key), `${label}: unsupported field ${key.slice(0, 80)}`)
}
function identifier(key) {
  return typeof key === 'string' && /^[A-Za-z][\w-]{0,79}$/.test(key) && !Object.hasOwn(Object.prototype, key) && key !== 'prototype'
}
function safeField(key) {
  return identifier(key) && !/(?:url|uri|auth|apikey|credential|secret|token|password|cookie|headers?|endpoint|webhook|callback|proxy|hostname|basepath|redirect|^script|command|exec|^key$|^host$|^method$|^path$)/.test(canonical(key))
}
export function isExtraKey(key) { return safeField(key) && !reserved.has(canonical(key)) }

function validateField(rule, value, name, arrayAllowed = true) {
  const type = rule?.type
  const range = type === 'array' ? ['minItems', 'maxItems'] : type === 'string' ? ['minLength', 'maxLength'] :
    ['integer', 'number'].includes(type) ? ['minimum', 'maximum'] : []
  keys(rule, ['type', 'title', 'description', 'default', ...range, type === 'array' ? 'items' : 'enum'], name)
  check(types.includes(type) || (arrayAllowed && type === 'array'), `${name}: unsupported schema type`)
  for (const key of range) {
    if (own(rule, key)) check(Number.isFinite(rule[key]) && (key.endsWith('imum') || (Number.isSafeInteger(rule[key]) && rule[key] >= 0)), `${name}: invalid ${key}`)
  }
  const [lo, hi] = range.map(k => rule[k])
  check(!(lo > hi), `${name}: inconsistent bounds`)
  if (type === 'array') {
    check(own(rule, 'items'), `${name}: missing items`)
    validateField(rule.items, undefined, `${name}[]`, false)
  }
  const matches = v => type === 'integer' ? Number.isSafeInteger(v) : type === 'number' ? Number.isFinite(v) :
    type === 'array' ? Array.isArray(v) : typeof v === type
  if (own(rule, 'enum')) check(Array.isArray(rule.enum) && rule.enum.length > 0 && rule.enum.length <= 256 && rule.enum.every(matches), `${name}: invalid enum`)
  if (value === undefined) return
  check(matches(value), `${name}: expected ${type}`)
  if (rule.enum) check(rule.enum.includes(value), `${name}: not in the allowed enum`)
  if (type === 'string') check(value.length <= 16384 && !/:\/\/|^\s*(?:\/\/|data:|file:|javascript:)/i.test(value), `${name}: URL or oversized value not permitted`)
  if (type === 'array') {
    check(value.length <= 128, `${name}: too many items`)
    for (const item of value) validateField(rule.items, item, `${name}[]`, false)
  }
  const measure = type === 'string' ? [...value].length : type === 'array' ? value.length : value
  check(!(measure < lo || measure > hi), `${name}: outside allowed range`)
}

/** Fail closed: an absent schema is an empty allowlist, never a pass-through. */
export function validateExtra(schema, extra = {}) {
  if (schema == null) schema = {}
  keys(schema, ['type', 'title', 'description', 'properties', 'required', 'additionalProperties', '$schema'], 'extraSchema')
  check((!own(schema, 'type') || schema.type === 'object') && (!own(schema, 'additionalProperties') || schema.additionalProperties === false), 'extraSchema must be a closed object')
  const fields = schema.properties ?? {}
  check(record(fields) && Object.keys(fields).length <= 128, 'extraSchema: invalid properties')
  check(record(extra), 'extra must be a JSON object')
  for (const key of Object.keys(extra)) check(isExtraKey(key) && own(fields, key) && extra[key] !== undefined, `extra: forbidden or undeclared field ${key.slice(0, 80)}`)
  const required = schema.required ?? []
  check(Array.isArray(required) && required.every(k => isExtraKey(k) && own(fields, k)), 'extraSchema: invalid required fields')
  for (const [key, rule] of Object.entries(fields)) {
    check(isExtraKey(key), `extraSchema: reserved or unsafe field ${key.slice(0, 80)}`)
    check(!required.includes(key) || own(extra, key), `extra.${key} is required`)
    validateField(rule, extra[key], `extra.${key}`)
  }
}

function local(doc, node) {
  for (let i = 0; own(node, '$ref'); i++) {
    const ref = node.$ref
    check(i < 8 && typeof ref === 'string' && ref.startsWith('#/') && ref.length < 512, 'Only bounded local $ref references supported')
    node = doc
    for (const key of ref.slice(2).split('/')) {
      check(own(node, key) && !['__proto__', 'constructor', 'prototype'].includes(key), 'Invalid schema reference')
      node = node[key]
    }
  }
  return node
}

function importField(doc, src, array = true) {
  const field = local(doc, src)
  check(record(field) && (types.includes(field.type) || (array && field.type === 'array')), 'unsupported field')
  const rule = { type: field.type }
  for (const key of ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'enum']) {
    if (own(field, key)) rule[key] = field[key]
  }
  if (rule.type === 'array') rule.items = importField(doc, field.items, false)
  validateField(rule, undefined, 'import')
  if (rule.enum) {
    check(rule.enum.every(v => typeof v !== 'string' || /^[\w .:/+-]{1,100}$/.test(v) && !v.includes('://')), 'unsafe enum')
    rule.enum = [...rule.enum]
  }
  if (own(field, 'default') && !['string', 'array'].includes(rule.type)) {
    validateField(rule, field.default, 'default')
    rule.default = field.default
  }
  return rule
}

export function importExtraSchema(document, schema, omit = []) {
  const source = local(document, schema)
  const properties = {}
  const required = []
  for (const [name, value] of Object.entries(source?.properties ?? {})) {
    if (required.length >= 128 || Object.keys(properties).length >= 128) break
    if (!isExtraKey(name) || omit.includes(name)) continue
    try { properties[name] = importField(document, value) } catch { continue }
    if (Array.isArray(source.required) && source.required.includes(name)) required.push(name)
  }
  return { type: 'object', properties, required, additionalProperties: false }
}

function route(path, poll = false) {
  check(typeof path === 'string' && path.length <= 512 && /^\/?[A-Za-z0-9._~{}\/-]+$/.test(path), 'custom: use relative paths without query or host')
  const parts = path.replace(/^\//, '').split('/')
  check(parts.every(s => s && s !== '.' && s !== '..' && (!/[{}]/.test(s) || (poll && s === '{{task_id}}'))), 'custom: unsafe path segment')
  if (poll) check(parts.filter(s => s === '{{task_id}}').length === 1, 'custom.poll.path needs one {{task_id}} segment')
}

// Own property and array index lookups only, no JSONPath interpreter.
function lookup(data, path) {
  check(typeof path === 'string' && path.length <= 256 && /^\$(?:\.[\w-]+|\[\d{1,5}\])+$/.test(path), 'custom: invalid result path')
  for (const [, prop, index] of path.matchAll(/\.([\w-]+)|\[(\d+)\]/g)) {
    if (prop) check(identifier(prop), 'custom: unsafe result path')
    const key = prop ?? index
    data = (prop ? record(data) : Array.isArray(data)) && own(data, key) ? data[key] : undefined
  }
  return data
}

function renderBody(body, values, used) {
  let nodes = 0
  function render(node, depth) {
    check(++nodes <= 512 && depth <= 12, 'custom: oversized template')
    if (record(node)) {
      const result = {}
      for (const [key, item] of Object.entries(node)) {
        check(safeField(key), `custom: unsafe body key ${key.slice(0, 80)}`)
        const value = render(item, depth + 1)
        if (value !== undefined) result[key] = value
      }
      return result
    }
    if (Array.isArray(node)) return node.map(item => render(item, depth + 1)).filter(item => item !== undefined)
    if (typeof node !== 'string') {
      check(node === null || typeof node === 'boolean' || Number.isFinite(node), 'custom: expected JSON template')
      return node
    }
    const token = /^\{\{([\w.-]+)\}\}$/.exec(node)?.[1]
    if (token) {
      const isExtra = token.startsWith('extra.') && isExtraKey(token.slice(6))
      check(isExtra || common.includes(token), `custom: unsupported placeholder ${token.slice(0, 80)}`)
      if (token === 'image' || token === 'images') check(!used.has('image') && !used.has('images'), 'custom: use only one image placeholder')
      used.add(token)
      return isExtra ? values.extra?.[token.slice(6)] : values[token]
    }
    check(node.length <= 1024 && !/[{}]|:\/\/|^\s*(?:\/\/|data:|file:|javascript:|bearer\s|sk-)/i.test(node), 'custom: invalid literal or placeholder')
    return node
  }
  check(record(body), 'custom: body must be an object')
  return render(body, 0)
}

function statusList(value) {
  const list = Array.isArray(value) ? value : [value]
  check(list.length && list.every(s => typeof s === 'string' && s.length > 0 && s.length <= 80), 'custom: invalid polling status')
  return list
}

export function validateCustom(p) {
  const c = p?.custom
  keys(c, ['auth', 'generate', 'edit', 'response', 'poll'], 'custom')
  check(['bearer', 'none', 'x-api-key'].includes(c.auth ?? 'bearer'), 'custom: invalid auth')
  for (const action of ['generate', 'edit']) {
    const op = c[action]
    if (action === 'edit' && op === undefined) continue
    keys(op, ['path', 'method', 'body'], `custom.${action}`)
    check((op.method ?? 'POST') === 'POST', 'custom: only JSON POST supported')
    route(op.path)
    const used = new Set()
    renderBody(op.body, {}, used)
    check(used.has('prompt'), `custom.${action}: missing {{prompt}}`)
    if (action === 'edit') check(used.has('image') || used.has('images'), 'custom.edit: missing {{image}} or {{images}}')
  }
  if (!own(c, 'poll')) {
    keys(c.response, ['imagePath'], 'custom.response')
    lookup(null, c.response.imagePath)
    return
  }
  keys(c.response, ['taskIdPath'], 'custom.response')
  lookup(null, c.response.taskIdPath)
  const q = c.poll
  keys(q, ['path', 'method', 'statusPath', 'imagePath', 'successStatus', 'failureStatus', 'intervalMs', 'timeoutMs'], 'custom.poll')
  check((q.method ?? 'GET') === 'GET', 'custom.poll: only GET supported')
  route(q.path, true)
  lookup(null, q.statusPath)
  lookup(null, q.imagePath)
  const ok = statusList(q.successStatus), failed = statusList(q.failureStatus)
  check(!ok.some(s => failed.includes(s)), 'custom.poll: overlapping status values')
  const interval = q.intervalMs ?? 3000, timeout = q.timeoutMs ?? 300000
  check(Number.isInteger(interval) && interval >= 500 && interval <= 60000 && Number.isInteger(timeout) && timeout >= interval && timeout <= 3600000, 'custom.poll: invalid interval or timeout')
}

export async function generateCustom(p, input, io) {
  validateCustom(p)
  validateExtra(input.spec?.extraSchema, input.extra)
  io.signal?.throwIfAborted()
  const c = p.custom
  const refs = input.references ?? []
  const op = refs.length ? c.edit ?? c.generate : c.generate
  const images = refs.map(ref => `data:${ref.mime};base64,${Buffer.from(ref.data).toString('base64')}`)
  const used = new Set()
  const body = renderBody(op.body, { ...input, images: images.length ? images : undefined, image: images[0] }, used)
  for (const key of ['aspect_ratio', 'resolution', 'size', 'quality', 'background']) {
    const value = input[key]
    if (value && value !== 'auto' && value !== 'opaque') check(used.has(key), `custom: ${key} has no mapping`)
  }
  if (refs.length) check(input.spec?.edit !== false && (used.has('images') || (refs.length === 1 && used.has('image'))), 'custom: template cannot send all edit references')
  for (const key of Object.keys(input.extra ?? {})) check(used.has(`extra.${key}`), `custom: extra.${key} has no mapping`)
  const headers = { Accept: 'application/json' }
  if (c.auth !== 'none') {
    check(typeof io.apiKey === 'string' && io.apiKey.trim(), 'custom: missing credential')
    if (c.auth === 'x-api-key') headers['x-api-key'] = io.apiKey
    else headers.Authorization = `Bearer ${io.apiKey}`
  }
  let result = await io.json(op.path, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const q = c.poll
  if (q) {
    const id = lookup(result, c.response.taskIdPath)
    check((typeof id === 'string' || Number.isSafeInteger(id)) && /^[\w~-][\w.~-]{0,255}$/.test(String(id)), 'custom: invalid or missing task ID')
    const pollPath = q.path.replace('{{task_id}}', String(id))
    const interval = q.intervalMs ?? 3000, timeout = q.timeoutMs ?? 300000
    const deadline = Date.now() + timeout
    for (let i = 0; ; i++) {
      io.signal?.throwIfAborted()
      check(i < Math.ceil(timeout / interval) && Date.now() < deadline, 'custom: polling timed out; the task may still be running')
      result = await io.json(pollPath, { method: 'GET', headers })
      const status = lookup(result, q.statusPath)
      check(typeof status === 'string' && status, 'custom: missing task status')
      if (statusList(q.successStatus).includes(status)) break
      check(!statusList(q.failureStatus).includes(status), 'custom: image task failed or was cancelled')
      await io.wait(Math.max(0, Math.min(interval, deadline - Date.now())))
    }
  }
  io.signal?.throwIfAborted()
  const image = lookup(result, (q ?? c.response).imagePath)
  check(typeof image === 'string' && image.trim(), 'custom: no image at configured imagePath')
  return io.image(image)
}

/** Produce an inert draft. Never follow servers, example values or external references. */
export function importSchema(document, operationPath) {
  if (typeof document === 'string') {
    check(document.length <= 1048576, 'Schema document exceeds 1 MiB')
    document = JSON.parse(document)
  }
  check(record(document), 'Expected OpenAPI 3 or JSON Schema object')
  let source = document
  let path = operationPath || '/generate'
  const warnings = ['仅为草案，请确认 API 根地址与路径、认证、参数映射、必填值和返回路径；不会导入服务器、示例、描述或认证信息。']
  if (own(document, 'paths')) {
    check(record(document.paths), 'Expected OpenAPI paths')
    const choices = Object.keys(document.paths).filter(k => own(document.paths[k], 'post'))
    check(choices.length, 'No POST operation found')
    path = operationPath || choices[0]
    if (!operationPath && choices.length > 1) warnings.push('有多个 POST 路径，暂选第一项；请确认或指定 operationPath。')
    check(choices.includes(path), 'POST operation not found')
    const request = local(document, document.paths[path].post?.requestBody)
    source = request?.content?.['application/json']?.schema
    check(source, 'OpenAPI 3 application/json requestBody required')
  } else if (document.components?.schemas?.Input) source = document.components.schemas.Input
  route(path)
  source = local(document, source)
  check(record(source?.properties), 'Expected object schema with properties')
  const fields = source.properties
  const names = Object.keys(fields)
  check(names.length <= 256, 'Too many schema properties')
  const promptKey = ['prompt', 'text', 'description'].find(k => own(fields, k)) ?? 'prompt'
  if (!own(fields, 'prompt')) warnings.push('未检测到标准 prompt，请核对提示词字段。')
  const extraSchema = importExtraSchema(document, source, [promptKey])
  const body = { [promptKey]: '{{prompt}}' }
  let skipped = 0
  for (const key of names) {
    if (key === promptKey) continue
    if (key === 'image' && own(fields, 'images')) { skipped++; continue }
    if (common.includes(key)) body[key] = `{{${key}}}`
    else if (own(extraSchema.properties, key)) body[key] = `{{extra.${key}}}`
    else { skipped++; continue }
    if (key === 'image' || key === 'images') warnings.push('请确认图片输入接受 data URL，确认后再为模型开启编辑。')
  }
  if (skipped) warnings.push(`已跳过 ${skipped} 个不支持或敏感字段，请对照原文检查。`)
  warnings.push('仅支持部分 Schema 约束。返回路径默认假设同步 $.data[0].b64_json；异步接口请手动配置 poll。')
  const custom = { auth: 'bearer', generate: { path, body }, response: { imagePath: '$.data[0].b64_json' } }
  validateCustom({ custom })
  return { custom, extraSchema, warnings }
}
