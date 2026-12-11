import type { ChatRequest, FakeModelStep } from '../integration';
import { fakeTriage } from './fake-triage';
import { translateSchemaV1 } from './prompts/translate';
import { triageSchemaV1 } from './prompts/triage';
import { detectLanguage } from './reply-rules';

/*
 * 开发、e2e 与测试里 Fake 模型的默认应答中 ai 自己知道的写法（协调者 2026-12-06 定，合并期待办 12；ADR 0014 修订）。
 * Fake 按 JSON Schema 造值时，translate 的原文语言取输出模式里的示例 en，来信记下的语言就全是英语，回复检查的「语言一致」
 * （reply-rules.ts 的 checkLanguage）会把给西班牙语客户写的西班牙语回复拦下。这里让 translate 的原文语言按正文检测：与回复检查
 * 同一个 detectLanguage（eld），判不准时回 en；译文照旧是「（模拟）」。只管 Fake，真实网关由模型判。
 * triage 按来信的内容给意图、情绪、期限（fake-triage.ts，合并期待办 18）。
 * integration 只依赖 core，不能引用 ai（ADR 0005），由组装根经 FakeModels.answerByDefault 装上（src/fake-models.ts）。
 */

/** Fake 的译文（与按 JSON Schema 造的字符串同一个写法） */
const FAKE_TRANSLATION = '（模拟）';

/** 判不准时的原文语言（输出模式的示例值） */
const FALLBACK_LANGUAGE = 'en';

/** translate 提示词里的来信正文：占位 customer_message 是不可信段，同名标签定界（prompts/registry.ts 的 delimit） */
const CUSTOMER_MESSAGE = /<customer_message>\n([\s\S]*)\n<\/customer_message>/;

export function fakeModelDefaults(request: ChatRequest): FakeModelStep | undefined {
  const user = [...request.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  if (request.tool?.name === triageSchemaV1.name) return { output: fakeTriage(user) };
  if (request.tool?.name !== translateSchemaV1.name) return undefined;
  const body = CUSTOMER_MESSAGE.exec(user)?.[1] ?? '';
  return {
    output: {
      sourceLanguage: detectLanguage(body) ?? FALLBACK_LANGUAGE,
      translation: FAKE_TRANSLATION,
    },
  };
}
