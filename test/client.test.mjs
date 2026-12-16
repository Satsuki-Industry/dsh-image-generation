import test from 'node:test'
import assert from 'node:assert/strict'

async function loadClient() {
  let definition
  globalThis.window = {
    __ModuleLoader__: {
      load(value) {
        definition = value
      },
    },
  }
  await import(`../client.js?test=${Date.now()}-${Math.random()}`)
  assert.ok(definition, 'client.js must call window.__ModuleLoader__.load')
  return definition
}

function makeFakeReact() {
  return {
    Fragment: 'Fragment',
    createElement(type, props, ...children) {
      return { type, props: props || {}, children }
    },
    useState(initial) {
      return [typeof initial === 'function' ? initial() : initial, () => {}]
    },
    useEffect() {},
  }
}

function collectText(node) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (Array.isArray(node)) return node.map(collectText).join(' ')
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (node.type === 'style') return ''
  return node.children.map(collectText).join(' ')
}

function hasType(node, type) {
  if (node === null || typeof node !== 'object') return false
  if (Array.isArray(node)) return node.some(child => hasType(child, type))
  if (node.type === type) return true
  return node.children.some(child => hasType(child, type))
}

function hasComponent(node, name) {
  if (node === null || typeof node !== 'object') return false
  if (Array.isArray(node)) return node.some(child => hasComponent(child, name))
  if (typeof node.type === 'function' && node.type.name === name) return true
  return node.children.some(child => hasComponent(child, name))
}

function findComponent(node, name) {
  if (node === null || typeof node !== 'object') return undefined
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findComponent(child, name)
      if (found) return found
    }
    return undefined
  }
  if (typeof node.type === 'function' && node.type.name === name) return node.type
  for (const child of node.children) {
    const found = findComponent(child, name)
    if (found) return found
  }
  return undefined
}

test('client registers a keyed image_gen tool view and its own locale dictionaries', async () => {
  const definition = await loadClient()
  assert.equal(definition.id, 'dsh-image-generation')
  const required = []
  const react = makeFakeReact()
  const plugin = definition.factory((name) => {
    required.push(name)
    assert.equal(name, 'react', 'the client half may only require React')
    return react
  })
  assert.deepEqual(required, ['react'])
  assert.deepEqual(plugin.inject, ['slots', 'locale'])

  const effects = []
  const locales = []
  const registrations = []
  const ctx = {
    inject(names, install) {
      assert.deepEqual(names, ['configForms', 'remote', 'remote.credentials'])
      install(ctx)
    },
    configForms: { get(id) { assert.equal(id, 'image-generation'); return {} } },
    remote: { credentials: {} },
    effect(fn) {
      const dispose = fn()
      effects.push(dispose)
      return dispose
    },
    locale: {
      bind(ns) { return key => locales.find(entry => entry.ns === ns).dictionaries.zh[key] },
      register(ns, dictionaries) {
        locales.push({ ns, dictionaries })
        return () => {}
      },
    },
    slots: {
      inject(slotName, fn) {
        assert.ok(['tool.call.toolview', 'settings.section'].includes(slotName))
        return fn()
      },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
  }
  plugin.apply(ctx)

  assert.equal(locales.length, 1)
  assert.equal(locales[0].ns, 'imageGeneration')
  assert.deepEqual(
    Object.keys(locales[0].dictionaries.en).sort(),
    Object.keys(locales[0].dictionaries.zh).sort(),
  )
  assert.equal(effects.length, 1)
  assert.equal(registrations.length, 2)
  assert.equal(registrations[1].options.name, 'settings.section')
  assert.equal(registrations[1].options.id, 'image-generation')
  assert.equal(registrations[1].options.label(), '图像生成')
  assert.deepEqual(registrations[0].options, {
    name: 'tool.call.toolview',
    key: 'image_gen',
    locale: 'imageGeneration',
  })
  assert.equal(typeof registrations[0].component, 'function')
  assert.equal(registrations[0].component.name, 'ImageGenToolView')
})

test('client view presents running, successful, and failed calls without external imports', async () => {
  const definition = await loadClient()
  const react = makeFakeReact()
  const plugin = definition.factory(() => react)
  let component
  plugin.apply({
    inject() {},
    effect(fn) {
      return fn()
    },
    locale: {
      register() {
        return () => {}
      },
    },
    slots: {
      inject(_name, fn) {
        return fn()
      },
      register(_options, value) {
        component = value
        return () => {}
      },
    },
  })
  assert.equal(typeof component, 'function')

  const running = component({
    phase: 'start',
    block: {
      name: 'image_gen',
      args: {
        text(key) {
          return key === 'prompt' ? 'a watercolor lighthouse' : undefined
        },
        value() {
          return undefined
        },
      },
    },
    toolName: 'image_gen',
  })
  const runningText = collectText(running)
  assert.match(runningText, /Generate image/)
  assert.match(runningText, /a watercolor lighthouse/)
  assert.match(runningText, /Generating image/)
  assert.equal(running.props['data-state'], 'running')

  const attachment = {
    attachmentId: 'att_1',
    mediaType: 'image/png',
    bytes: 2048,
    width: 1024,
    height: 768,
    name: 'result.png',
  }
  const settled = component({
    phase: 'result',
    block: {
      kind: 'tool-result',
      name: 'image_gen',
      args: {
        text() {
          return undefined
        },
        value() {
          return undefined
        },
      },
      call: { name: 'image_gen', argsRaw: JSON.stringify({ prompt: 'a watercolor lighthouse' }) },
      content: [
        { type: 'text', text: 'Generated image saved to: C:\\work\\generated_images\\s\\c.png' },
        { type: 'image', attachment },
      ],
      isError: false,
      meta: {
        path: 'C:\\work\\generated_images\\s\\c.png',
        width: 1024,
        height: 768,
        bytes: 2048,
        provider: 'cpa',
        model: 'gpt-image-2',
        requestedQuality: 'low',
        edited: false,
      },
    },
    toolName: 'image_gen',
    loadImage: async () => 'blob:test',
    openFile() {},
  })
  const settledText = collectText(settled)
  assert.equal(settled.props['data-state'], 'ok')
  assert.match(settledText, /Generate image/)
  assert.match(settledText, /1024 × 768 px/)
  assert.match(settledText, /2 KB/)
  assert.match(settledText, /cpa · gpt-image-2 · low/)
  assert.match(settledText, /C:\\work\\generated_images\\s\\c\.png/)
  assert.equal(hasType(settled, 'img'), false, 'images are rendered by ImagePreview after loadImage resolves')
  const body = settled.children.find(child => child && child.props && child.props.className === 'dsh-imagegen-body')
  assert.ok(body)
  assert.equal(hasComponent(body, 'ImagePreview'), true)
  const preview = findComponent(body, 'ImagePreview')
  const previewTree = preview({
    attachment,
    loadImage: async () => 'blob:test',
    t: key => ({
      imageName: 'Generated image', loading: 'Loading image…', openImage: 'Open image',
      openImageNamed: 'Open image {name}', loadFailed: 'Could not load image · Retry',
    }[key] ?? key),
    onOpen: () => {},
  })
  assert.equal(previewTree.type, 'button')
  assert.equal(collectText(previewTree), 'Loading image…')

  const edited = component({
    phase: 'result',
    block: {
      kind: 'tool-result',
      content: [{ type: 'text', text: 'ok' }, { type: 'image', attachment }],
      isError: false,
      meta: { path: 'C:\\x.png', width: 1024, height: 768, bytes: 2048, edited: true },
    },
    toolName: 'image_gen',
    loadImage: async () => 'blob:test',
  })
  assert.match(collectText(edited), /Edit image/)

  const failed = component({
    phase: 'result',
    block: {
      kind: 'tool-result',
      content: [{ type: 'text', text: 'Error: credential "CPA_API_KEY" is not configured' }],
      isError: true,
    },
    toolName: 'image_gen',
  })
  const failedText = collectText(failed)
  assert.equal(failed.props['data-state'], 'error')
  assert.match(failedText, /Failed/)
  assert.match(failedText, /CPA_API_KEY.*not configured/)
})
