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
