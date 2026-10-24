# 04: NewAPI 模型渠道实测

Type: task
Status: resolved
Assignee: leo.xia（提供 NewAPI 地址与测试 key；之后由代理实测；2026-10-24 认领）
Blocked by: None
Map: [第二期探路地图](../map.md)

## Question

NewAPI 网关上实际能用哪些模型：Claude、GPT 的具体型号与原生接口（Claude `/v1/messages`、GPT Responses）是否透传；嵌入与重排是否可用（`research/llm-uses` U-07、U-08）；工具调用、结构化输出、图片输入是否可用；限流与计费方式。模型选择与编排形态（见「AI 介入方式与同类最佳实践」）依赖这些事实。

HITL：用户提供 NewAPI 的地址与测试用 key（放在不进 git 的环境文件）；拿到后由代理逐项实测并记录结果（不写 key）。

## Answer

用户 2026-10-24 提供网关 `https://api.forcome.com` 与测试 key（写在不进 git 的 `deploy/.env.staging` 的 `NEWAPI_BASE_URL`、`NEWAPI_API_KEY`；key 在聊天里出现过，测完要作废换新），并指定用 **deepseek-v4.1-flash**。实测（脚本在会话临时目录，不入库）：

- **模型清单**（`/v1/models`，12 个）：deepseek-v4.1-flash、deepseek-v4-flash（两者上游都报 `deepseek-flash`）；gpt-5.4-mini、gpt-5.5、gpt-5.6-luna / sol / terra、gpt-6.1-sol、gpt-6-astra / luna / sol；text-embedding-3-small。**没有 Claude，也没有重排模型。**
- **deepseek-v4.1-flash**：对话可用，是推理模型（每次都有 reasoning tokens），简单请求 1.5–3 秒，流式首包约 1 秒；工具调用可用（`finish_reason=tool_calls`，参数正确）；**`response_format: json_schema` 不支持**（400「This response_format type is unavailable now」），`json_object` 可用但不按枚举约束（中文枚举返回了英文值），要靠代码校验加重试；图片输入可用（绿底图正确认出颜色与订单号 113-5566112-7788990）；中文要点写西班牙语回复质量可用；usage 返回上下文缓存命中与未命中的 token 数。
- **接口格式**：Chat Completions、Responses（`/v1/responses`）、Anthropic 格式 `/v1/messages`（网关转换，返回 thinking 块）对 deepseek 都可用。
- **GPT**：gpt-5.6-* 与 gpt-6* 系列可用（1.5–3 秒）；gpt-5.4-mini 报「该分组没有可用账号」，gpt-5.5 报上游「已从 Codex with ChatGPT sign-in 下线」——说明 **GPT 渠道背后是 ChatGPT 订阅账号经 Codex 登录**，用作生产业务的稳定性与合规要评估。
- **嵌入**：text-embedding-3-small 可用，1536 维（限流头 10000 请求、1000 万 token）。**重排**：没有可用渠道（503「分组 vip 下模型 rerank 无可用渠道」）。
- **限流与计费**：对话响应带 `x-ratelimit-limit-requests: 200`（窗口未写明）；响应里没有价格，计费看 NewAPI 后台。
- **对设计的影响**（交「AI 介入方式与编排」）：主模型按用户指定用 deepseek-v4.1-flash；ADR 0001 / 0012 原定「Claude 经 NewAPI 走原生 /v1/messages」不再成立，要修订；结构化输出改为 `json_object` + 代码按 schema 校验与重试（与 ADR 0014「代码治理」一致）；备用模型从可用的 GPT 型号里选，并先评估 ChatGPT 订阅账号渠道的风险；检索只有嵌入、没有重排；客户数据（含个人信息）将发给 DeepSeek，是否可接受一并确认（ADR 0004 不脱敏）。

补充（2026-10-24，用户指定重排模型）：重排用 **Qwen/Qwen3-Reranker-8B**。实测这把 key 所在分组（vip）还没有这个模型的渠道：`/v1/rerank` 返回 503「分组 vip 下模型 Qwen/Qwen3-Reranker-8B 无可用渠道」。要在 NewAPI 后台加一个提供该模型的渠道（如 SiliconFlow）并开放给 vip 分组，开通后再测一次 `/v1/rerank`（请求体 `{model, query, documents, top_n}`）。

补充（2026-10-24，用户开通渠道后复测）：Qwen/Qwen3-Reranker-8B 可用。`/v1/rerank`（`{model, query, documents, top_n}`，响应 `results[].index / relevance_score`）连续 3 次 200，时延 2.1 秒（首次）、0.9 秒、0.4 秒；中文查询「吸尘器吸力变弱怎么办」对 6 条中英西混合文档，三条相关的（中文滚刷、西语与英语清洁滤芯）得分 0.99 以上排在前面，无关的（充电线、退货政策、墨西哥运费）0.0002 以下——跨语言重排效果好；usage 只返回 prompt_tokens。
