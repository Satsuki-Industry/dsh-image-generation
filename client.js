/**
 * Client half of the image-generation bundle.
 *
 * DSH's tool layer does not render images for an unregistered tool name, so this
 * registers a keyed `tool.call.toolview` for `image_gen`. It uses the
 * Gateway-authorized `loadImage` callback supplied to every tool view; it does
 * not import a Harness Client package or handle attachment URLs itself.
 */

window.__ModuleLoader__.load({
  id: 'dsh-image-generation',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'imageGeneration'

    const ZH = {
      generateTitle: '生成图片',
      editTitle: '编辑图片',
      generating: '正在生成图片…',
      failed: '失败',
      loading: '正在加载图片…',
      loadFailed: '图片加载失败 · 重试',
      openImage: '打开图片',
      openImageNamed: '打开图片 {name}',
      imageName: '生成的图片',
      dimensions: '{width} × {height} px',
      metaDetails: '{model} · {quality}',
      notSaved: '未保存到工作区',
      noImageData: '结果中没有可显示的图片。',
      openPath: '打开 {path}',
    }

    const EN = {
      generateTitle: 'Generate image',
      editTitle: 'Edit image',
      generating: 'Generating image…',
      failed: 'Failed',
      loading: 'Loading image…',
      loadFailed: 'Could not load image · Retry',
      openImage: 'Open image',
      openImageNamed: 'Open image {name}',
      imageName: 'Generated image',
      dimensions: '{width} × {height} px',
      metaDetails: '{model} · {quality}',
      notSaved: 'Not saved to the workspace',
      noImageData: 'The result contained no displayable image.',
      openPath: 'Open {path}',
    }

    const labels = {
      section: ['图像生成', 'Image generation'],
      intro: ['选择默认供应商，或在对话中按次指定。提示词和参考图会发送至所选地址，可能消耗额度。', 'Set a default or name a provider in chat. Prompts and references go to its endpoint and may incur charges.'],
      readOnly: ['当前配置只读。', 'Configuration is read-only.'],
      unavailable: ['无法读取供应商配置，请检查插件是否启用及配置格式。', 'Cannot load providers. Check plugin activation and configuration.'],
      waiting: ['正在读取设置…', 'Loading settings…'],
      add: ['添加供应商', 'Add provider'], edit: ['编辑', 'Edit'], remove: ['移除', 'Remove'],
      removeHint: ['只移除供应商，不删除凭据或历史图片。', 'Credentials and previous images remain after removal.'],
      removeNow: ['确认移除', 'Confirm removal'], selected: ['默认', 'Default'], choose: ['设为默认', 'Make default'],
      identity: ['供应商 ID', 'Provider ID'], name: ['显示名称', 'Display name'], protocol: ['接口协议', 'Protocol'],
      endpoint: ['API 根地址', 'API base URL'], model: ['默认模型 ID', 'Default model ID'],
      models: ['手动模型（每行一个 ID）', 'Manual models (one ID per line)'],
      discovery: ['从供应商获取模型或参数', 'Discover models or parameters from provider'],
      advanced: ['高级：模型定义 JSON', 'Advanced: model definitions (JSON)'],
      advancedHint: ['用 JSON 数组替代手动列表，可包含 edit、options、extraSchema。请勿粘贴密钥。', 'Replace the manual list with a JSON array supporting edit, options and extraSchema. Never paste credentials.'],
      custom: ['REST 模板（JSON）', 'REST template (JSON)'],
      review: ['请核对地址和参数。保存后，插件可按此配置发送请求。更换地址后请单独设置密钥。', 'Check the destination and parameters. Saving authorizes requests using these settings. A new endpoint needs its own key.'],
      save: ['保存供应商', 'Save provider'], cancel: ['取消', 'Cancel'], saved: ['设置已保存。', 'Settings saved.'],
      invalid: ['请检查唯一 ID、名称、API 地址和默认模型。ID 以小写字母开头，仅含小写字母、数字和短横线，最长 32 位。', 'Check the unique ID, name, endpoint and default model. IDs start with a lowercase letter and allow lowercase letters, digits and hyphens, up to 32 characters.'],
      invalidJson: ['模型列表须为 JSON 数组，模板须为 JSON 对象，均不能包含密钥。', 'Use a JSON array for models and a JSON object for the template, without credentials.'],
      rejected: ['未保存。请检查配置及写入权限；若设置已更改，请取消后重新编辑。', 'Not saved. Check configuration and permissions. If settings changed, cancel and edit again.'],
      changed: ['其他窗口已修改配置。草稿尚未保存，请复制需要的内容再取消。', 'Settings changed elsewhere. Copy any unsaved changes before cancelling.'],
      busy: ['正在保存…', 'Saving…'], key: ['API 密钥', 'API key'], configured: ['已配置密钥', 'Key configured'],
      missing: ['未配置密钥', 'No key set'], unknown: ['密钥状态未知', 'Key status unavailable'],
      keySave: ['保存密钥', 'Save key'], keyReplace: ['替换密钥', 'Replace key'], keyDone: ['密钥已保存。', 'Key saved.'],
      keyError: ['无法保存密钥，请检查凭据权限或刷新设置。', 'Key not saved. Check credential permissions or reload settings.'],
      keyHint: ['先保存供应商，再单独设置 API 密钥。密钥只写入 DSH 凭据库。', 'Save the provider first, then add its API key separately in the DSH credential store.'],
      shared: ['此密钥与 CPA 聊天模型共享，请在「设置 → 模型」中管理。', 'This key is shared with CPA chat. Manage it in Settings → Models.'],
      keyRef: ['凭据引用', 'Credential reference'], noAuth: ['无需密钥', 'No key required'],
      check: ['查询与导入', 'Discovery and import'],
      help: ['在对话中让助手用 image_list_models（指定供应商 ID、refresh: true）刷新名单，用 image_model_info 查询参数。通过 image_import_schema 读取本地 OpenAPI 文件后，核对草案并将对应 JSON 粘贴至高级模型定义或 REST 模板。', 'In chat, ask for image_list_models with the provider ID and refresh: true, or image_model_info for parameters. Use image_import_schema on a local OpenAPI file, review the draft, then paste the relevant JSON into advanced model definitions or the REST template.'],
      hashFailure: ['当前环境不支持安全生成凭据引用，请从安全连接打开设置。', 'Open Settings over a secure connection to generate a credential reference.'],
    }
    for (const [key, [zh, en]] of Object.entries(labels)) { ZH[key] = zh; EN[key] = en }

    const CSS = `
.dsh-imagegen { display: flex; flex-direction: column; min-width: 0; }
.dsh-imagegen-row {
  display: flex; align-items: center; min-width: 0;
  min-height: calc(24px + var(--dsh-content-font-delta, 0px));
  color: var(--dsw-alias-label-tertiary); transition: color 100ms ease;
}
.dsh-imagegen-leading {
  flex: none; width: calc(16px + var(--dsh-content-font-delta, 0px));
  height: calc(16px + var(--dsh-content-font-delta, 0px));
  display: inline-flex; align-items: center; justify-content: center;
  margin-right: 6px; color: inherit;
}
.dsh-imagegen-leading svg { width: calc(14px + var(--dsh-content-font-delta, 0px)); height: calc(14px + var(--dsh-content-font-delta, 0px)); }
.dsh-imagegen-title {
  flex: none; font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px)); color: inherit;
}
.dsh-imagegen-sep {
  flex: none; width: 2px; height: 2px; border-radius: 1px; margin: 0 8px;
  background: var(--dsw-alias-label-caption);
}
.dsh-imagegen-summary {
  flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px)); color: inherit;
}
.dsh-imagegen-failed { color: var(--dsw-alias-state-error-primary); }
.dsh-imagegen-running {
  flex: none; display: inline-flex; align-items: center; gap: 5px; margin-left: 8px;
  font-size: var(--dsh-content-font-size-secondary, 13px);
  line-height: calc(24px + var(--dsh-content-font-delta, 0px));
  color: var(--dsw-alias-label-caption); white-space: nowrap;
}
.dsh-imagegen-pulse {
  width: 5px; height: 5px; border-radius: 50%; background: currentColor;
  animation: dsh-imagegen-pulse 1.2s ease-in-out infinite;
}
@keyframes dsh-imagegen-pulse { 0%, 100% { opacity: .35; } 50% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .dsh-imagegen-pulse { animation: none; opacity: .8; } }
.dsh-imagegen-error {
  margin: 4px 0 4px 4px; white-space: pre-wrap; overflow-wrap: anywhere;
  font: var(--dsw-font-markdown-code-block-small);
  color: var(--dsw-alias-state-error-primary);
}
.dsh-imagegen-body {
  display: flex; flex-direction: column; align-items: flex-start; gap: 4px;
  min-width: 0; max-width: 100%; margin: 4px 0 4px 4px;
}
.dsh-imagegen-gallery { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 8px; max-width: 100%; }
.dsh-imagegen-frame {
  display: inline-flex; align-items: center; justify-content: center; padding: 0;
  overflow: hidden; border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-markdown-code-block);
  color: inherit; font: inherit; max-width: 100%;
}
.dsh-imagegen-frame[data-clickable='true'] { cursor: pointer; }
@media (hover: hover) {
  .dsh-imagegen-frame[data-clickable='true']:hover { border-color: var(--dsw-alias-border-l2); }
}
.dsh-imagegen-image {
  display: block; width: auto; height: auto; max-width: min(240px, 100%); max-height: 240px;
}
.dsh-imagegen-loading {
  display: inline-flex; align-items: center; justify-content: center;
  width: 240px; height: 120px; max-width: 100%;
  font-size: var(--dsh-content-font-size-secondary, 13px); color: var(--dsw-alias-label-tertiary);
}
.dsh-imagegen-retry {
  margin: 0; padding: 10px 12px; border: 0.5px dashed var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg); background: transparent; cursor: pointer;
  color: var(--dsw-alias-state-error-primary); font: inherit;
  font-size: var(--dsh-content-font-size-secondary, 13px);
}
.dsh-imagegen-meta {
  display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px;
  max-width: 100%; color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-markdown-code-block-small);
}
.dsh-imagegen-path {
  min-width: 0; margin: 0; padding: 0; border: 0; background: none; color: inherit;
  font: inherit; text-align: left; overflow-wrap: anywhere;
  text-decoration: underline dotted; text-underline-offset: 3px;
}
.dsh-imagegen-path[data-clickable='true'] { cursor: pointer; }
@media (hover: hover) {
  .dsh-imagegen-path[data-clickable='true']:hover { color: var(--dsw-alias-label-secondary); }
}
.dsh-imagegen-note {
  max-width: 100%; white-space: pre-wrap; overflow-wrap: anywhere;
  font: var(--dsw-font-xs-13); color: var(--dsw-alias-label-tertiary);
}
.dsh-imagegen-note[data-error='true'] { color: var(--dsw-alias-state-error-primary); }
`

    function isRecord(value) {
      return typeof value === 'object' && value !== null && !Array.isArray(value)
    }

    function positiveInteger(value) {
      return typeof value === 'number' && Number.isInteger(value) && value > 0
    }

    function textOf(content) {
      if (!Array.isArray(content)) return ''
      return content
        .filter(part => isRecord(part) && part.type === 'text' && typeof part.text === 'string')
        .map(part => part.text)
        .join('\n')
        .trim()
    }

    function readPresentation(block) {
      let prompt = ''
      let referencedPaths
      let lastImages
      const args = block && block.args
      if (args && typeof args.text === 'function') {
        try { prompt = args.text('prompt') || '' } catch { prompt = '' }
        try { referencedPaths = args.value('referenced_image_paths') } catch { referencedPaths = undefined }
        try { lastImages = args.value('num_last_images_to_include') } catch { lastImages = undefined }
      }
      if (prompt === '') {
        let raw
        if (isRecord(block) && typeof block.argsRaw === 'string') raw = block.argsRaw
        else if (isRecord(block) && isRecord(block.call) && typeof block.call.argsRaw === 'string') raw = block.call.argsRaw
        if (raw) {
          try {
            const parsed = JSON.parse(raw)
            if (isRecord(parsed)) {
              if (typeof parsed.prompt === 'string') prompt = parsed.prompt
              referencedPaths = parsed.referenced_image_paths
              lastImages = parsed.num_last_images_to_include
            }
          } catch {
            // A preparing call can carry a partial JSON prefix.
          }
        }
      }
      const editing = (Array.isArray(referencedPaths) && referencedPaths.length > 0)
        || (typeof lastImages === 'number' && Number.isInteger(lastImages) && lastImages >= 1 && lastImages <= 5)
      const normalized = typeof prompt === 'string' ? prompt.replace(/\s+/gu, ' ').trim() : ''
      return { prompt: normalized, editing }
    }

    function attachmentList(content) {
      if (!Array.isArray(content)) return []
      const images = []
      for (const part of content) {
        if (!isRecord(part) || part.type !== 'image' || !isRecord(part.attachment)) continue
        const attachment = part.attachment
        if (typeof attachment.attachmentId !== 'string' || attachment.attachmentId === '') continue
        if (typeof attachment.mediaType !== 'string') continue
        if (!positiveInteger(attachment.bytes) || !positiveInteger(attachment.width) || !positiveInteger(attachment.height)) continue
        images.push(attachment)
      }
      return images
    }

    function formatBytes(bytes) {
      if (!positiveInteger(bytes)) return ''
      if (bytes >= 1024 * 1024) {
        const value = bytes / (1024 * 1024)
        return `${value >= 10 ? Math.round(value) : value.toFixed(1)} MB`
      }
      if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
      return `${bytes} B`
    }

    function icon() {
      return h('svg', {
        viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7,
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false',
      },
      h('rect', { x: 3.5, y: 5, width: 15, height: 13, rx: 2.5 }),
      h('circle', { cx: 8.3, cy: 9.5, r: 1.25, fill: 'currentColor', stroke: 'none' }),
      h('path', { d: 'M5 15.5l4-3.2 2.7 2.2 3.2-3.4 2.7 2.8' }),
      h('path', { d: 'M19.5 2.5l.9 2.2 2.1.9-2.1.9-.9 2.2-.9-2.2-2.1-.9 2.1-.9.9-2.2z', fill: 'currentColor', stroke: 'none' }))
    }

    function ImagePreview({ attachment, loadImage, t, onOpen, altText }) {
      const [src, setSrc] = React.useState(() => {
        try { return typeof loadImage?.peek === 'function' ? (loadImage.peek(attachment) ?? null) : null } catch { return null }
      })
      const [failed, setFailed] = React.useState(false)
      const [attempt, setAttempt] = React.useState(0)

      React.useEffect(() => {
        let live = true
        if (typeof loadImage !== 'function') {
          setFailed(true)
          return () => { live = false }
        }
        setFailed(false)
        try { setSrc(typeof loadImage.peek === 'function' ? (loadImage.peek(attachment) ?? null) : null) } catch { setSrc(null) }
        Promise.resolve()
          .then(() => loadImage(attachment))
          .then((url) => { if (live) setSrc(url) }, () => { if (live) setFailed(true) })
        return () => { live = false }
      }, [attachment, attempt])

      const label = attachment.name || t('imageName')
      const alt = altText || label
      if (failed) {
        return h('button', {
          type: 'button', className: 'dsh-imagegen-retry',
          onClick: () => { setAttempt(value => value + 1) },
        }, t('loadFailed'))
      }
      const child = src
        ? h('img', { className: 'dsh-imagegen-image', src, alt, draggable: false })
        : h('span', { className: 'dsh-imagegen-loading', role: 'status' }, t('loading'))
      if (typeof onOpen === 'function') {
        return h('button', {
          type: 'button', className: 'dsh-imagegen-frame', 'data-clickable': 'true',
          onClick: onOpen, title: t('openImage'), 'aria-label': t('openImageNamed', { name: label }),
        }, child)
      }
      return h('div', { className: 'dsh-imagegen-frame' }, child)
    }

    function ImageGenToolView(props) {
      const { block, phase, toolName, loadImage, openFile } = props
      const fallbackT = (key, params) => (EN[key] ?? key).replace(/\{(\w+)\}/g, (match, name) => name in (params || {}) ? String(params[name]) : match)
      const t = typeof props.t === 'function' ? props.t : fallbackT
      const parsed = readPresentation(block)
      const meta = phase === 'result' && isRecord(block.meta) ? block.meta : {}
      const editing = parsed.editing || meta.edited === true
      const title = t(editing ? 'editTitle' : 'generateTitle')
      const running = phase !== 'result'
      const failed = !running && block.isError === true
      const state = running ? 'running' : failed ? 'error' : 'ok'
      const images = running || failed ? [] : attachmentList(block.content)
      const resultText = !running && isRecord(block) ? textOf(block.content) : ''

      let errorText = ''
      if (failed) {
        errorText = resultText
        if (errorText.startsWith('Error: ')) errorText = errorText.slice(7)
        if (errorText === '' && isRecord(block.error)) {
          errorText = block.error.reason || block.error.message || block.error.code || ''
        }
        if (errorText === '') errorText = t('failed')
      }

      const path = typeof meta.path === 'string' && meta.path.length > 0 ? meta.path : null
      const first = images[0]
      const width = positiveInteger(meta.width) ? meta.width : (first ? first.width : null)
      const height = positiveInteger(meta.height) ? meta.height : (first ? first.height : null)
      const bytes = positiveInteger(meta.bytes) ? meta.bytes : (first ? first.bytes : null)
      const metaParts = []
      if (width !== null && height !== null) metaParts.push(t('dimensions', { width, height }))
      const byteText = formatBytes(bytes)
      if (byteText) metaParts.push(byteText)
      if (typeof meta.provider === 'string' && meta.provider) metaParts.push(meta.provider)
      if (typeof meta.model === 'string' && meta.model !== '') {
        metaParts.push(typeof meta.requestedQuality === 'string' && meta.requestedQuality !== ''
          ? t('metaDetails', { model: meta.model, quality: meta.requestedQuality })
          : meta.model)
      }
      const openPath = path !== null && typeof openFile === 'function'
        ? () => { openFile(path) }
        : undefined

      const summaryText = failed ? t('failed') : (parsed.prompt || (state === 'ok' && metaParts.length > 0 ? metaParts[0] : ''))
      const summaryProps = { className: `dsh-imagegen-summary${failed ? ' dsh-imagegen-failed' : ''}`, title: summaryText || undefined }

      const header = h('div', { className: 'dsh-imagegen-row' },
        h('span', { className: 'dsh-imagegen-leading', 'aria-hidden': 'true' }, icon()),
        h('span', { className: 'dsh-imagegen-title' }, title),
        summaryText ? h('span', { className: 'dsh-imagegen-sep', 'aria-hidden': 'true' }) : null,
        summaryText ? h('span', summaryProps, summaryText) : null,
        running ? h('span', { className: 'dsh-imagegen-running', role: 'status', 'aria-live': 'polite' },
          h('span', { className: 'dsh-imagegen-pulse', 'aria-hidden': 'true' }),
          t('generating')) : null)

      let body = null
      if (failed) {
        body = errorText !== '' ? h('div', { className: 'dsh-imagegen-error', role: 'alert' }, errorText) : null
      } else if (!running) {
        const metaRow = []
        if (path !== null) {
          if (openPath) {
            metaRow.push(h('button', {
              key: 'path', type: 'button', className: 'dsh-imagegen-path', 'data-clickable': 'true',
              title: t('openPath', { path }), onClick: openPath,
            }, path))
          } else {
            metaRow.push(h('span', { key: 'path', className: 'dsh-imagegen-path' }, path))
          }
        } else {
          const note = typeof meta.saveError === 'string' && meta.saveError !== '' ? meta.saveError : t('notSaved')
          metaRow.push(h('span', { key: 'not-saved', className: 'dsh-imagegen-note' }, note))
        }
        if (metaParts.length > 0) metaRow.push(h('span', { key: 'meta' }, metaParts.join(' · ')))
        if (images.length > 0) {
          body = h('div', { className: 'dsh-imagegen-body' },
            h('div', { className: 'dsh-imagegen-gallery' }, images.map((attachment, index) =>
              h(ImagePreview, {
                key: `${attachment.attachmentId}:${index}`,
                attachment,
                loadImage,
                t,
                onOpen: openPath,
                altText: parsed.prompt || undefined,
              }))),
            metaRow.length > 0 ? h('div', { className: 'dsh-imagegen-meta' }, metaRow) : null)
        } else {
          body = h('div', { className: 'dsh-imagegen-body' },
            h('div', { className: 'dsh-imagegen-note' }, t('noImageData')),
            resultText ? h('div', { className: 'dsh-imagegen-note' }, resultText) : null,
            metaRow.length > 0 ? h('div', { className: 'dsh-imagegen-meta' }, metaRow) : null)
        }
      }

      return h('div', {
        className: 'dsh-imagegen', 'data-imagegen-view': 'true', 'data-state': state,
        'data-tool': toolName || 'image_gen', role: 'group', 'aria-label': title,
      },
      h('style', null, CSS),
      header,
      body)
    }

    const settingsCSS = `
.ig-settings {display:grid;grid-template-columns:minmax(0,1fr);gap:16px;max-width:720px;color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px;overflow-wrap:anywhere}
.ig-settings h2 {margin:0;font-size:16px;font-weight:500;line-height:24px}
.ig-settings small,.ig-settings p {display:block;margin:0;color:var(--dsw-alias-label-tertiary)}
.ig-settings article {display:grid;grid-template-columns:minmax(0,1fr);gap:10px;padding:12px 14px;border:1px solid var(--dsw-alias-settings-card-stroke);background:var(--dsw-alias-settings-card-fill);border-radius:var(--dsw-radius-xl)}
.ig-settings .ig-actions {display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ig-settings .ig-fields {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));gap:10px}
.ig-settings label {display:grid;gap:4px;font-size:13px;min-width:0}
.ig-settings button,.ig-settings input:not([type=checkbox]),.ig-settings textarea,.ig-settings select {box-sizing:border-box;font:inherit;color:inherit;min-width:0;background:var(--dsw-alias-bg-module-platform);border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);padding:6px 10px;width:100%}
.ig-settings textarea {font:var(--dsw-font-markdown-code-block-small);resize:vertical;min-height:76px}
.ig-settings button {cursor:pointer;width:auto;background:transparent;padding:4px 10px;font-size:13px}
.ig-settings button:disabled {opacity:.5;cursor:default}
.ig-settings button.ig-primary,.ig-settings .ig-badge {background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground);border-color:transparent}
.ig-settings .ig-badge {padding:0 7px;border-radius:var(--dsw-radius-sm);font-size:12px}
.ig-settings .ig-error,.ig-settings [role=alert] {color:var(--dsw-alias-state-error-primary)}
.ig-settings [role=status] {color:var(--dsw-alias-state-success-primary)}
.ig-settings summary {cursor:pointer}
@media (hover:hover) {.ig-settings button:not(:disabled):not(.ig-primary):hover {background:var(--dsw-alias-interactive-bg-hover)} .ig-settings button.ig-primary:not(:disabled):hover {background:var(--dsw-alias-button-primary-hover)}}`

    const protocols = {
      'openai-images': ['OpenAI Images', ''],
      gemini: ['Gemini', 'https://generativelanguage.googleapis.com/v1beta'],
      replicate: ['Replicate', 'https://api.replicate.com/v1'],
      fal: ['fal.ai', 'https://queue.fal.run'],
      'custom-rest': ['Custom REST', ''],
    }
    const sample = { auth: 'bearer', generate: { path: '/generate', body: { prompt: '{{prompt}}', model: '{{model}}' } }, response: { imagePath: '$.data[0].b64_json' } }
    const endpoint = url => url.trim().replace(/\/+$/u, '')
    async function credentialName(id, url) {
      const bytes = new TextEncoder().encode(endpoint(url))
      const hash = await crypto.subtle.digest('SHA-256', bytes)
      const tag = Array.from(new Uint8Array(hash, 0, 6), n => n.toString(16).padStart(2, '0')).join('')
      return `IMAGE_${id.replace(/-/gu, '_')}_${tag}_API_KEY`.toUpperCase()
    }
    const pretty = value => JSON.stringify(value, null, 2)
    function draftFor(provider) {
      const models = provider.models ?? []
      const advanced = models.some(m => typeof m !== 'string' && Object.keys(m).some(key => key !== 'id'))
      return { ...provider, discovery: provider.protocol !== 'custom-rest' && provider.discovery !== false, advanced, list: models.map(m => m.id ?? m).join('\n'), definitions: pretty(models), template: pretty(provider.custom ?? sample) }
    }
    function readJson(text) {
      return JSON.parse(text, (k, v) => {
        if (/^(?:__proto__|constructor|prototype|authorization|(?:x[-_])?api[-_]?key|token|secret|password)$/iu.test(k)) throw new Error('invalidJson')
        return v
      })
    }
    async function parseDraft(draft, providers, original) {
      const id = draft.id.trim(), name = draft.name.trim(), baseURL = endpoint(draft.baseURL), model = draft.model.trim()
      let url
      try { url = new URL(baseURL) } catch { throw new Error('invalid') }
      if (!/^[a-z][a-z0-9-]{0,31}$/u.test(id) || !name || !model || !Object.hasOwn(protocols, draft.protocol)
        || providers.some(p => p !== original && p.id === id)
        || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)))
        || /[?#\\\s]/u.test(baseURL) || url.username || url.password) throw new Error('invalid')
      let models, custom
      try {
        models = draft.advanced ? readJson(draft.definitions) : draft.list.split(/[,\n]/u).map(s => s.trim()).filter(Boolean).map(id => ({ id }))
        if (!Array.isArray(models) || !models.every(m => typeof (m?.id ?? m) === 'string')) throw new Error()
        if (draft.protocol === 'custom-rest') {
          custom = readJson(draft.template)
          if (!isRecord(custom) || !custom.generate?.path || !custom.response) throw new Error()
        }
      } catch { throw new Error('invalidJson') }
      let apiKeyEnv
      try {
        apiKeyEnv = original && original.id === id && original.protocol === draft.protocol && endpoint(original.baseURL) === baseURL && original.apiKeyEnv
          ? original.apiKeyEnv : await credentialName(id, baseURL)
      } catch { throw new Error('hashFailure') }
      const result = { ...original, id, name, baseURL, model, models, apiKeyEnv, protocol: draft.protocol, discovery: !!draft.discovery }
      if (custom) result.custom = custom
      else delete result.custom
      return result
    }

    function bindSettings(ctx) {
      const form = ctx.configForms.get('image-generation')
      const subscribe = f => form.subscribe(f), snapshot = () => form.getSnapshot()
      const credentials = ctx.remote.credentials
      function Credential({ provider, disabled, t }) {
        const ref = provider.apiKeyEnv
        const [info, setInfo] = React.useState(null)
        const [message, setMessage] = React.useState('')
        const [editing, setEditing] = React.useState(false)
        const input = React.useRef(null)
        const busy = message === 'busy'
        React.useEffect(() => {
          let live = true
          async function describe() {
            const res = await credentials.describe([ref])
            if (live && res.ok) setInfo(res.value[ref])
          }
          if (ref) void describe().catch(() => {})
          return () => { live = false }
        }, [ref])
        if (provider.custom?.auth === 'none') return h('small', null, t('noAuth'))
        if (ref === 'CPA_API_KEY') return h('small', null, t('shared'))
        async function save() {
          const secret = input.current.value.trim()
          input.current.value = ''
          setMessage('busy')
          try {
            if (!secret || ref !== await credentialName(provider.id, provider.baseURL)) throw new Error()
            const result = await credentials.set(ref, secret)
            if (!result.ok) throw new Error()
            setInfo({ ...info, configured: true }); setMessage('keyDone'); setEditing(false)
          } catch { setMessage('keyError') }
        }
        const label = info?.configured ? 'keyReplace' : 'keySave'
        return h('div', null,
          h('div', { className: 'ig-actions' }, h('small', null, t(!info ? 'unknown' : info.configured ? 'configured' : 'missing')),
            !editing && h('button', { type: 'button', disabled: disabled || !info?.writable, onClick: () => { setEditing(true); setMessage('') } }, t('key'))),
          editing && h(React.Fragment, null,
            h('small', null, `${t('keyRef')}: ${ref}`),
            h('label', null, t('key'), h('input', { type: 'password', ref: input, autoComplete: 'new-password', disabled: busy || disabled })),
            h('div', { className: 'ig-actions' },
              h('button', { type: 'button', disabled: busy || disabled, onClick: save }, t(label)),
              h('button', { type: 'button', disabled: busy, onClick: () => { setEditing(false); setMessage('') } }, t('cancel')))),
          message && h('small', { role: message === 'keyError' ? 'alert' : 'status' }, t(message)))
      }

      return function ProviderSettings({ t }) {
        const snap = React.useSyncExternalStore(subscribe, snapshot)
        const [editor, setEditor] = React.useState(null)
        const [message, setMessage] = React.useState('')
        if (snap.status === 'loading') return h('p', { role: 'status' }, t('waiting'))
        let config
        try { config = JSON.parse(snap.value.providersJson) } catch { return h('p', { role: 'alert' }, t('unavailable')) }
        if (!Array.isArray(config?.providers)) return h('p', { role: 'alert' }, t('unavailable'))
        const { providers, defaultProvider } = config
        const busy = message === 'busy'
        const stale = !!editor && snap.revision !== editor.revision
        const locked = !snap.writable || stale || busy
        function begin(index, remove = false) {
          const provider = providers[index] ?? { id: '', name: '', baseURL: '', protocol: 'openai-images', model: '', discovery: true }
          setMessage(''); setEditor({ index, remove, revision: snap.revision, draft: draftFor(provider) })
        }
        function cancel() { setEditor(null); setMessage('') }
        async function commit(defaultId) {
          if (locked) return
          setMessage('busy')
          try {
            const next = [...providers]
            if (editor) {
              const { index, draft, remove } = editor
              if (remove) next.splice(index, 1)
              else next[index] = await parseDraft(draft, providers, providers[index])
            }
            const value = JSON.stringify({ ...config, defaultProvider: defaultId, providers: next })
            const ok = await form.mutate([{ op: 'set', path: ['providersJson'], value }], snap.revision)
            if (!ok) throw new Error('rejected')
            setEditor(null); setMessage('saved')
          } catch (e) { setMessage(['invalid', 'invalidJson', 'hashFailure'].includes(e.message) ? e.message : 'rejected') }
        }
        function button(key, action, className = '') {
          return h('button', { type: 'button', className, disabled: key === 'cancel' ? busy : locked, onClick: action }, t(key))
        }
        function editorBody() {
          const d = editor.draft
          const change = patch => { setMessage(''); setEditor({ ...editor, draft: { ...d, ...patch } }) }
          const field = (label, key = label, area = false) => h('label', null, t(label), h(area ? 'textarea' : 'input', {
            disabled: busy || (key === 'id' && !!providers[editor.index]), value: d[key], spellCheck: false,
            rows: area ? 6 : undefined, onChange: e => change({ [key]: e.target.value }),
          }))
          const check = (key, action) => h('label', { className: 'ig-actions' }, h('input', { type: 'checkbox', disabled: busy, checked: !!d[key], onChange: action }), t(key))
          const switchProtocol = e => {
            const protocol = e.target.value
            change({ protocol, baseURL: protocols[protocol][1], discovery: protocol !== 'custom-rest' })
          }
          const fields = editor.remove ? h('p', null, t('removeHint')) : h(React.Fragment, null,
            h('div', { className: 'ig-fields' }, field('identity', 'id'), field('name')),
            h('label', null, t('protocol'), h('select', { value: d.protocol, onChange: switchProtocol, disabled: busy },
              Object.entries(protocols).map(([id, [name]]) => h('option', { key: id, value: id }, name)))),
            field('endpoint', 'baseURL'), field('model'),
            d.protocol !== 'custom-rest' && check('discovery', () => change({ discovery: !d.discovery })),
            check('advanced', () => {
              if (d.advanced) {
                try {
                  const models = readJson(d.definitions)
                  if (models.some(m => typeof m !== 'string' && Object.keys(m).some(k => k !== 'id'))) throw new Error()
                  change({ advanced: false, list: models.map(m => m.id ?? m).join('\n') })
                } catch { setMessage('invalidJson') }
              } else change({ advanced: true, definitions: pretty(d.list.split(/[,\n]/u).map(s => s.trim()).filter(Boolean).map(id => ({ id }))) })
            }),
            d.advanced && h('small', null, t('advancedHint')),
            d.advanced ? field('advanced', 'definitions', true) : field('models', 'list', true),
            d.protocol === 'custom-rest' && field('custom', 'template', true),
            h('small', null, t('review')), h('small', null, t('keyHint')))
          return h(React.Fragment, null, fields,
            h('div', { className: 'ig-actions' }, button(editor.remove ? 'removeNow' : 'save', () => commit(defaultProvider), editor.remove ? 'ig-error' : 'ig-primary'), button('cancel', cancel)),
            stale && h('p', { role: 'alert' }, t('changed')), feedback)
        }
        const feedback = message && h('p', { role: busy || message === 'saved' ? 'status' : 'alert' }, t(message))
        return h('section', { className: 'ig-settings' }, h('style', null, settingsCSS),
          h('h2', null, t('section')), h('p', null, t('intro')),
          !snap.writable && h('p', null, t('readOnly')), !editor && feedback,
          providers.map((p, index) => h('article', { key: p.id },
            h('div', { className: 'ig-actions' }, h('strong', null, p.name), h('small', null, p.id),
              p.id === defaultProvider && h('span', { className: 'ig-badge' }, t('selected'))),
            editor?.index === index ? editorBody() : h(React.Fragment, null,
              h('div', null, `${protocols[p.protocol]?.[0] ?? p.protocol} · ${p.model}`, h('small', null, p.baseURL)),
              !editor && h(Credential, { provider: p, t, disabled: locked, key: p.apiKeyEnv }),
              !editor && h('div', { className: 'ig-actions' }, button('edit', () => begin(index)),
                p.id !== defaultProvider && button('choose', () => commit(p.id)),
                p.id !== defaultProvider && button('remove', () => begin(index, true), 'ig-error'))))),
          !editor ? h('div', { className: 'ig-actions' }, button('add', () => begin(providers.length), 'ig-primary'))
            : editor.index >= providers.length && h('article', null, editorBody()),
          h('details', null, h('summary', null, t('check')), h('p', null, t('help'))))
      }
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'image-generation: locale dictionaries')
        ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
          name: 'tool.call.toolview',
          key: 'image_gen',
          locale: NS,
        }, ImageGenToolView))
        ctx.inject(['configForms', 'remote', 'remote.credentials'], scope => {
          const translate = ctx.locale.bind(NS)
          scope.slots.inject('settings.section', () => scope.slots.register({
            name: 'settings.section', id: 'image-generation', order: 11, locale: NS, label: () => translate('section'),
          }, bindSettings(scope)))
        })
      },
    }
  },
})
