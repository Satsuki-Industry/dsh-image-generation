# 原生图片接口

在供应商设置中选协议、填 API 根地址及密钥，并指定默认模型。下表只给出格式示例，不代表账号已有权限。不要在根地址、模型名或 `extra` 里填写密钥。

| 协议 | API 根地址 | 模型 ID 示例 | 发现范围 |
| --- | --- | --- | --- |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta` | `gemini-3.1-flash-image` | 分页读取 `models.list`，以名称中的独立 `image` 及 `generateContent` 能力筛选 Gemini 候选；不含 Imagen。最多五页，名称匹配不保证模型可用。 |
| `replicate` | `https://api.replicate.com/v1` | `black-forest-labs/flux-schnell` | 只查询已配置的 `owner/model` 和默认模型的详情；读取最新版或指定版本的 `openapi_schema.components.schemas.Input`。 |
| `fal` | `https://queue.fal.run` | `fal-ai/flux/schnell` | 仅将已配置的端点 ID 及默认 ID 传给公开 `https://api.fal.ai/v1/models`，以 `expand=openapi-3.0` 查询参数，不发送密钥或提示词。自定义队列根地址改查该根下的 `/v1/models`，不向官方目录发送 ID。 |

Replicate 和 fal 的目录覆盖多种媒体与任务，因此不会自动注册整个市场。只添加可信、支持 `prompt` 和图片输出的模型。发现仅提取常见的参考图字段、尺寸模式和可校验的额外字段，不执行远端脚本或访问外部 `$ref`。复杂联合类型、嵌套结构及特定模型的业务约束可能无法导入；可以手工指定模型配置，或停用发现以避免目录请求。

## 如何调用

三种协议都请省略 `quality`（或传 `auto`），不要指定透明背景。优先让模型自己决定画布，即 `size: "auto"`。指定 `aspect_ratio` 时不要同时指定像素尺寸。`resolution` 只能用于明确支持该字段的模型。

- **Gemini**：使用 `generateContent`，参考图作为 `inlineData`，`size` 转换为最简宽高比；`aspect_ratio`、`resolution` 分别映射为 `imageConfig.aspectRatio`、`imageConfig.imageSize`。已声明的 `extra` 放入 `generationConfig`。读取第一张非思考图片，不依赖文本回答。连续编辑会重新发送参考图，不续传原生聊天状态。
- **Replicate**：官方模型使用 `/models/{owner}/{name}/predictions`；社区模型请在模型对象的 `options.version` 填入版本 ID（仅版本哈希，不带 `owner/name:`），使用 `/predictions`。`extra` 写入预测的 `input`。只取首张输出。
- **fal**：用完整端点 ID 提交，例如 `/fal-ai/flux/schnell`；仅用 `owner/app` 两段拼装状态、结果和取消路径。`extra` 合入提交参数。文生图和图生图常是两个不同端点，须分别配置；不自动切换端点。只取首张输出。官方返回的媒体 URL 可能公开可读。

Replicate 与 fal 编辑只支持接受内联 data URL 的端点，不另行上传文件。示例模型对象（字段按实际接口修改）：

```json
{
  "id": "vendor/model",
  "edit": true,
  "options": {
    "imageField": "image_input",
    "multiple": true,
    "requiresImage": false,
    "sizeMode": "aspect_ratio"
  }
}
```

`imageField` 支持 `image`、`images`、`input_image`、`input_images`、`image_input`、`image_url`、`image_urls`。未识别且未配置时，Replicate 默认 `image`，fal 默认 `image_url`。`multiple` 表示字段接受数组；`requiresImage` 表示纯文生图不可用。`sizeMode` 取 `aspect_ratio`（比例，Replicate 默认）、`dimensions`（顶层 `width`、`height`）或 `image_size`（尺寸对象，fal 默认）。这些映射只负责转换，不保证供应商支持具体尺寸。

## 取消与验证边界

异步任务每 1.5 秒查询一次，最多 240 次，受工具更短的超时约束。取得任务 ID 后若中途停止、超时或查询异常，适配器以独立的三秒时限尝试一次远端取消。未收到 ID、供应商已开始处理或取消接口不可用时，不能保证停止计费。Gemini 为同步请求，只中断本地等待。插件不会自动重提生成请求。

仅用模拟 IO 验证协议、发现、错误和取消，未用真实密钥或计费请求验证。官方资料：[Gemini 模型](https://ai.google.dev/api/models) · [Gemini GenerateContent](https://ai.google.dev/api/generate-content) · [Replicate HTTP API](https://replicate.com/docs/reference/http) · [Replicate 预测](https://replicate.com/docs/topics/predictions/create-a-prediction) · [fal 模型搜索](https://fal.ai/docs/platform-apis/v1/models.md) · [fal 队列](https://fal.ai/docs/documentation/model-apis/inference/queue.md)。
