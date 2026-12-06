---
status: accepted
---

# 模型接入层用 Vercel AI SDK，Claude 经 NewAPI 以 Anthropic 原生格式调用

生产系统的模型层要同时适配 Claude、OpenAI GPT 与任意 OpenAI 兼容接口。接入层采用 Vercel AI SDK（`ai` 包）统一调用，按提供方分别用 `@ai-sdk/anthropic`（经 NewAPI 网关的 Anthropic 原生 `/v1/messages`）、`@ai-sdk/openai`（GPT 走 Responses API）与 `@ai-sdk/openai-compatible`（其他兼容接口）。选它而不是自写薄适配层，是为了用一套成熟的统一接口承载工具调用、结构化输出与流式，减少自维护代码（2026-09-24 用户决定）。

## Considered Options

- 两家官方 SDK（`@anthropic-ai/sdk`、`openai`）+ 自写薄适配层与能力配置表：调研推荐项，控制力最强但要自维护三个适配器。
- LangChain.js：抽象过厚，依赖的 Anthropic SDK 落后，不采用。
- 以 OpenAI 兼容格式经 NewAPI 调 Claude：网关转换会丢失结构化输出、工具 `strict` 与缓存断点，不采用。

## Consequences

- Opus 5.5、Fable 5.1 禁止强制工具调用，而 AI SDK 有一种结构化输出模式依赖强制工具调用：必须锁定原生结构化输出模式，第 ④ 步回复检查用 Claude 原生结构化输出。
- AI SDK 大版本迭代快，需锁定版本、升级前跑回归评测。
- Claude 提示缓存断点经 `@ai-sdk/anthropic` 的提供方参数设置；GPT 为自动前缀缓存；兼容接口按无缓存估算成本。
- 结构化输出不可用时按四档降级（原生严格输出 → 非强制工具调用 + strict → 提示约束 + 本地校验修复重试 1 次 → 转人工，PRD E-03）；60 秒总时限由应用层统一截止时间控制，关闭 SDK 自带重试。
- 依据见分支 `research/llm-compat` 的 `docs/research/多模型接入.md`。

## 修订（2026-10-24，第二期探路：网关上没有 Claude，主模型改为 deepseek-v4.1-flash）

- **事实**（探路票「NewAPI 模型渠道实测」）：NewAPI 网关上没有 Claude；用户指定主模型 deepseek-v4.1-flash（推理模型，工具调用与图片输入可用）；`response_format: json_schema` 不支持，`json_object` 可用但不按枚举约束；GPT 渠道背后是 ChatGPT 订阅账号经 Codex 登录。
- **接入**：仍用 Vercel AI SDK；主模型经网关的 OpenAI 兼容 Chat Completions 调用（`@ai-sdk/openai-compatible`，推理内容或缓存用量取不到时再评估 `@ai-sdk/deepseek`）。标题与正文里「Claude 经 NewAPI 以 Anthropic 原生格式调用」「`@ai-sdk/anthropic`」不再适用。
- **结构化输出**：原定四档降级改为：`json_object` + 本地按 zod 模式校验 → 不合格时带校验错误重试 1 次 → 仍不合格按 E-03 转人工；枚举值由代码校验，不依赖模型约束。
- **后果里作废的部分**：Opus 5.5、Fable 5.1 禁止强制工具调用、Claude 提示缓存断点两条。DeepSeek 是自动前缀缓存（usage 返回命中与未命中的 token 数），ADR 0014 的上下文装配仍把可缓存的前三段放在最前。
- **备用模型**：GPT 订阅渠道不用于生产；备用改为网关上另开的一个不同上游的对话模型（探路票「备用对话模型渠道」），开通前主模型不可用时按 E-03 处理。

## 修订（2026-12-04，第二期探路：结构化输出与思考开关）

依据：探路票「备用对话模型渠道」的实测与其中的「Leader 过审（2026-12-04）」。

- **事实**（更正 10-24 修订「事实」里 `json_object`「不按枚举约束」一句）：提示词附完整 JSON Schema 并要求逐字取枚举值时，主模型的 `json_object` 与工具调用两种写法、英文代码与中文标签共四种组合，121 次全部通过模式与枚举校验；Qwen3.5-27B 用 `json_object` 时 30 次里 5 次把 Schema 外壳原样回显，用工具调用 31/31。主模型、gemini-3.5-flash、Qwen3.5 支持 `tool_choice` 指定工具，Qwen3-VL-32B-Instruct 不支持。主模型的 `reasoning_effort` 无效（设 `low` 时推理 token 不减）；`thinking: {"type": "disabled"}` 对 `draft`、重新起草、改写、换一版生效（推理 0），对 `triage` 与模型检查只部分生效。
- **结构化输出**（取代 10-24 修订的「`json_object` + zod」）：工具调用承载——输出模式定义成一个工具的参数，`tool_choice` 指定这个工具；枚举值用英文代码，界面文字由代码映射；代码按 zod 校验，不合格带校验错误重试 1 次，仍不合格按 ADR 0012 修订（2026-12-04）的失败与降级处理。不支持指定工具的模型退回 `json_object`，提示词附完整 JSON Schema 并要求逐字取枚举值。`triage` 输出与修改类别归类（`knowledge`）照此写。
  - 待验证：`draft` 的大输出（3 版草稿）本次没测。先按同一写法接，回归集上出现回显或截断再退回 `json_object`。
- **思考开关**：按用途配置（ADR 0012 修订 2026-12-04），经 AI SDK 的 provider options 透传到请求体（主模型 `thinking: {"type": "disabled"}`，Qwen3.5 `enable_thinking: false`），不用 `reasoning_effort`。开关是否生效以调用记录里的推理 token 核对。
- **时限**：后果里「60 秒总时限由应用层统一截止时间控制」改为后台与界面两档时限（ADR 0012 修订 2026-12-04）；仍由应用层按截止时间控制、关闭 SDK 自带重试，后台一档的排队重试由后台任务做（ADR 0008）。
- **备用模型**：10-24 修订「备用模型」条的选型与使用规则见 ADR 0012 修订（2026-12-04）。

## 修订（第 6 片落地，2026-12-05，合并期待办 07）

依据：合并期待办 07「模型接入层」的实现（`apps/server/src/modules/integration/model-client-real.ts`、`model-gateway.ts`）。

- **版本**：AI SDK 7 + `@ai-sdk/openai-compatible`，锁定版本；`@ai-sdk/deepseek` 不用（缓存用量从原始 usage 补读即可）。
- **结构化输出**：照 2026-12-04 修订用一个工具承载输出模式、`toolChoice` 指定这个工具；不用 SDK 的 `Output.object`（它走 `response_format: json_schema`，主模型不支持）。客户端只做 JSON 解析，按 zod 校验与带错误重试 1 次在网关。目录里的三个对话模型都支持指定工具，`json_object` 的退路先不写，等目录加进不支持的模型时再加。
- **system 的写法**：SDK 7 不收 messages 里的 system 消息，提示词的 system 几段按顺序合成 `instructions`（发到 OpenAI 兼容接口时仍是第一条 system 消息），其余照原样作为 messages。
- **思考开关**：按用途的三态（模型默认 · 关 · 开，ADR 0012 本节同名修订）。模型默认不传；关与开经 providerOptions 透传：deepseek 系 `thinking.type`、Qwen 系 `enable_thinking`、gemini 系 SDK 的 `reasoningEffort`（请求体里是 `reasoning_effort`，Gemini 映射成 thinking_level；关 → `minimal`、开 → `medium`，Gemini 3 系 Flash 的「关」是最低思考、不是完全不思考，依据 https://ai.google.dev/gemini-api/docs/openai 的 Thinking 一节，见 ADR 0012 本节同名修订）；不认识的模型不透传。生效与否以调用记录的推理 token 核对（进真实环境验收矩阵）。
- **重试与时限**：`maxRetries: 0` 关掉 SDK 自带重试；时限由网关按用途的截止时间用 AbortSignal 控制；排队重试走 E-03 的时间线（ADR 0012 本节同名修订）。
- **用量与实际型号**：SDK 7 的缓存读 token 只映射 `prompt_tokens_details.cached_tokens`，DeepSeek 原生的 `prompt_cache_hit_tokens` 从 `usage.raw` 补读；实际型号取 `response.modelId`，与请求的模型名一起记进调用记录，供型号漂移比较。
- **重排**：OpenAI 兼容接口没有重排，自写 `POST {baseUrl}/rerank`（2026-10-24 修订实测可用）；嵌入用 SDK 的 `embedMany`。
- **出站**：fetch 用共用的 undici 分流连接（ADR 0003）。
- **流式**：客户端有 `streamChat`（真实现用 `streamText`），网关的界面一档流式调用随第一个用到它的待办接上。
