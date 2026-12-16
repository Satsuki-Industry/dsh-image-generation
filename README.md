# dsh-image-generation

为 **DeepSeek Harness** 提供图像生成与图片编辑的插件。在设置中管理多个供应商，在对话中通过工具文生图、用参考图改图，或查询模型支持的参数。

![用 gpt-image-2.6 生成的橘白猫示例](docs/preview.jpg)

> 示例输出：通过 CPA 的 `gpt-image-2.6` 生成，未加水印。

## 功能

- **多家供应商**：支持 CPA / OpenAI Images 兼容接口、Gemini、Replicate、fal.ai，以及可配置的 JSON REST 接口。
- **对话内按次选择**：`provider` 与 `model` 可按次指定，不改变默认设置。切换聊天模型不会切换图片供应商。
- **图片编辑**：最多 5 张本地 PNG / JPEG / WebP 参考图，也可以直接引用对话中最近的图片。
- **设置界面**：在 **设置 → 图像生成** 中添加供应商、选择协议、刷新模型目录并单独保存 API 密钥。
- **生图结果**：保存到 `<工作区>/generated_images/<会话>/<调用>.<扩展名>`，同时作为 DSH 附件显示并可继续编辑。
- **凭据隔离**：供应商配置只保存凭据引用名；实际密钥由 DSH 凭据服务管理。

## 安装

需要 **DSH Desktop 0.3.0-rc.2**（`engines.dsh: ^0.3.0-rc.2`）。运行时没有额外的 npm 依赖。

```powershell
git clone https://github.com/Satsuki-Industry/dsh-image-generation.git
```

然后在 DSH 的插件管理中选择从本地目录安装，选中克隆下来的 `dsh-image-generation` 目录。本地目录安装采用链接方式，安装后请保留该目录。也可以在 DSH 助手中使用 `plugin_manager` 的 `install_bundle` 操作，把该目录的绝对路径作为目标。

安装并启用后，打开 **设置 → 图像生成**。

## 配置

1. 默认配置指向本机 CPA：`http://127.0.0.1:8317/v1`，模型 `gpt-image-2`，凭据引用为 `CPA_API_KEY`。如果 CPA 在其他地址运行，请在设置中改成实际可访问的 API 根地址。
2. 在设置页点击 **添加供应商**，填写唯一 ID、显示名称、协议和默认模型，然后点击 **保存供应商**。
3. 在对应供应商下点击 **API 密钥**，输入密钥并单独保存。密钥输入框不会回显已保存的值。原 CPA 已共用的 `CPA_API_KEY` 可直接复用，无须再次输入。
4. 点击 **设为默认** 选择默认供应商；用「列出我的图片供应商并刷新模型目录」之类的请求核对模型 ID 与可用性。
5. 开始生图，例如：「用 cpa 的 gpt-image-2.6 画一只趴在沙发上的写实橘白猫。」

API 根地址应包含版本前缀（OpenAI Images 为 `/v1`）；非本机回环地址必须使用 HTTPS，且地址中不能包含用户名、密码或查询参数。目录查询成功只代表接口可访问，不代表账号一定有生成权限。

更多说明：[配置与凭据](docs/settings.md) · [Gemini、Replicate、fal 协议](docs/native.md) · [自定义 REST、异步轮询与参数映射](docs/custom.md)

## 对话工具

| 工具 | 行为 |
|---|---|
| `image_gen` | 文生图或编辑。`provider` 与 `model` 可选，按次指定，不改变默认值。指定供应商却省略模型时使用该供应商的默认模型；只指定模型时在默认供应商内查找，不跨站猜测。 |
| `image_list_models` | 列出供应商、模型 ID、默认值、目录更新时间与告警。无参数读取缓存；指定 `provider`、`refresh: true` 查询目录，`offset` 翻页。手动名单不发探测请求。 |
| `image_model_info` | 查询 `provider`、`model` 的编辑、透明背景、参数 Schema 和映射信息；`null` 表示未知。 |
| `image_import_schema` | 读取当前工作区中 ≤1 MiB 的公开、脱敏 JSON 文件，`operationPath` 可指定 POST 路径。只返回草案，不会改设置、读取密钥或调用供应商。 |

`prompt` 必填。编辑时传 `referenced_image_paths`（最多 5 张本地图片，单张 ≤20 MiB），或传 `num_last_images_to_include`（1–5，包含最近的图片工具结果），不要混用。没有参考图则生成新图。相对路径基于当前会话目录。

`size` 可选 `auto`、`1024x1024`、`1536x1024`、`1024x1536`；`quality` 可选 `auto`、`low`、`medium`、`high`。原生 Gemini、Replicate、fal 适配器只使用 `auto` 质量，不支持透明背景；是否支持 `aspect_ratio`、`resolution` 等字段以 `image_model_info` 为准。`extra` 仅接受已声明且通过校验的字段。网关实际返回的尺寸可能与请求不同。

## 安全与限制

- 生图会把提示词和参考图发送给所选供应商，可能产生费用。插件不会自动改用另一家供应商重试；取消请求也不保证停止上游计费。
- 只读会话会在发起计费请求前拒绝生图。默认超时 300 秒，可在插件配置中用 `timeoutMs` 调整（1000–3600000 毫秒）；保存目录用 `saveDirectory` 设置，必须位于会话工作区内。
- 非回环地址必须使用 HTTPS。下载结果时拒绝私有地址、跨主机 URL、非 443 HTTPS 端口和重定向。不要把真实密钥写入地址、提示词、参考图或配置 JSON。
- Gemini、Replicate、fal 的目录发现与参数映射只做有限解析，不执行远端脚本、不访问外部 `$ref`。自定义 REST 模板不会执行表达式；继续前请人工核对根地址、鉴权、字段映射、结果路径和费用。
- 停用插件会移除工具与预览，但不会删除已生成的图片、设置或保存的凭据。

## 验证与开发

```powershell
node --test
```

离线回归使用 Node.js 24，共 37 项，全部通过。发布前已在 DSH Desktop 0.3.0-rc.2 中通过 CPA 的 `gpt-image-2.6` 实际生成示例图；Gemini、Replicate、fal 和 Custom REST 主要使用模拟 IO 验证，未以真实第三方账户逐一测试。

设计参考了 [Codex image-generation](https://github.com/openai/codex/tree/main/codex-rs/ext/image-generation)。本插件使用独立的 Images 接口，不依赖 Responses 内置生图工具。

## English quick guide

A DeepSeek Harness plugin for generating and editing images through CPA/OpenAI Images-compatible endpoints, Gemini, Replicate, fal.ai, or custom JSON APIs. Clone the repository, add its local directory as a DSH bundle (local installs are linked, so keep the clone in place), then open **Settings → Image generation** to configure a provider and save its API key separately. The default is a local CPA endpoint. Tools: `image_gen`, `image_list_models`, `image_model_info`, and `image_import_schema`. Prompts and references are sent to the selected provider and may incur charges; there is no automatic fallback. Run `node --test` with Node.js 24 to execute the offline suite. Licensed under MIT; see the [license](LICENSE).
