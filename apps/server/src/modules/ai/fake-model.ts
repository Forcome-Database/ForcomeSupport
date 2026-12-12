import type { ChatRequest, FakeModelStep } from '../integration';
import {
  knowledgeClusterSchemaV1,
  knowledgeDraftSchemaV1,
  knowledgeFaqSchemaV1,
  knowledgeInstructionsSchemaV1,
  knowledgeMergeSchemaV1,
} from './prompts/knowledge';
import { PERSONAL_INFO_RETRY } from './personal-info';
import { fakeBackTranslation, fakeDraft, fakeDraftCheck, fakeDraftRewrite } from './fake-draft';
import { fakeTriage } from './fake-triage';
import { checkDraftSchemaV1 } from './prompts/check-draft';
import { draftRewriteSchemaV1, draftSchemaV1 } from './prompts/draft';
import { backTranslateSchemaV1 } from './prompts/translate-reply';
import { translateSchemaV1 } from './prompts/translate';
import { triageSchemaV1 } from './prompts/triage';
import { detectLanguage } from './reply-rules';

/*
 * 开发、e2e 与测试里 Fake 模型的默认应答中 ai 自己知道的写法（协调者 2026-12-06 定，合并期待办 12；ADR 0014 修订）。
 * Fake 按 JSON Schema 造值时，translate 的原文语言取输出模式里的示例 en，来信记下的语言就全是英语，回复检查的「语言一致」
 * （reply-rules.ts 的 checkLanguage）会把给西班牙语客户写的西班牙语回复拦下。这里让 translate 的原文语言按正文检测：与回复检查
 * 同一个 detectLanguage（eld），判不准时回 en；译文照旧是「（模拟）」。只管 Fake，真实网关由模型判。
 * triage 按来信的内容给意图、情绪、期限（fake-triage.ts，合并期待办 18）；起草、草稿检查、改写与草稿的回译按提示词里的来信、事实与
 * 知识写（fake-draft.ts，合并期待办 21）。
 * integration 只依赖 core，不能引用 ai（ADR 0005），由组装根经 FakeModels.answerByDefault 装上（src/fake-models.ts）。
 */

/** Fake 的译文（与按 JSON Schema 造的字符串同一个写法） */
const FAKE_TRANSLATION = '（模拟）';

/** 判不准时的原文语言（输出模式的示例值） */
const FALLBACK_LANGUAGE = 'en';

/** translate 提示词里的来信正文：占位 customer_message 是不可信段，同名标签定界（prompts/registry.ts 的 delimit） */
const CUSTOMER_MESSAGE = /<customer_message>\n([\s\S]*)\n<\/customer_message>/;

export function fakeModelDefaults(request: ChatRequest): FakeModelStep | undefined {
  const knowledge = knowledgeDefaults(request);
  if (knowledge) return knowledge;
  const user = [...request.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  if (request.tool?.name === triageSchemaV1.name) return { output: fakeTriage(user) };
  const draft = draftDefaults(request, user);
  if (draft) return draft;
  if (request.tool?.name !== translateSchemaV1.name) return undefined;
  const body = CUSTOMER_MESSAGE.exec(user)?.[1] ?? '';
  return {
    output: {
      sourceLanguage: detectLanguage(body) ?? FALLBACK_LANGUAGE,
      translation: FAKE_TRANSLATION,
    },
  };
}

/*
 * knowledge 用途四个工具的默认应答（合并期待办 20）：按 JSON Schema 造的值对不上请求（聚类的候选组编号只给一个 1、并进不存在的
 * 已有类，周任务校验不过要重试到用尽），开发环境与 e2e 里每周一的聚类与起草、工单转已解决时的系统提议就都走不通。这里按请求
 * 里的内容照着写：聚类每个候选组自成一类（来信片段与已有类一样的并进那一类），名字取第一条片段；起草取类名作标题、来信与我方
 * 回复作正文；FAQ 取客户第一封来信作问题、我方最后一封回复作答案，网关带回「问答里有客户的个人信息」时去掉理由里列出的词再交
 * （真实模型收到理由会改成通用的写法；不去掉的话示例工单的来信带着姓名、订单号，坐席点「标记为 FAQ 候选」永远是 503）；合并在
 * 已有条目正文后接上新内容；处理说明的修改建议（合并期待办 43）按材料照着写：意图纠正按「改成了哪个意图」各出一条改「适用与不适用」，
 * 改后发出的出一条改「何时给哪种方案」的承诺写法，拒绝的出一条改「处理步骤」，工单号只取材料里的（最多 3 条）。真实网关由模型写。
 */

/** 不可信段的原值：第一条 user 消息里同名标签定界、JSON 编码（registry.ts 的 encodeUntrusted）；传进来的就是 JSON 文本的再解一层 */
function untrusted(request: ChatRequest, tag: string): unknown {
  const user = request.messages.find((m) => m.role === 'user')?.content ?? '';
  const found = new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`).exec(user);
  if (!found) return null;
  try {
    const value = JSON.parse(found[1]!) as unknown;
    if (typeof value !== 'string') return value;
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  } catch {
    return null;
  }
}

function clip(text: string, max: number): string {
  const flat = text.trim();
  return flat.length > max ? flat.slice(0, max).trimEnd() : flat;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null)
    : [];
}

/** 对话文字（model-jobs.ts 的 conversationText）拆回每一封：【客户 · 时刻】或【我方 · 时刻】开头，下一行是主题 */
function lettersOf(conversation: string): { who: string; body: string }[] {
  return conversation
    .split(/\n\n(?=【)/)
    .map((part) => /^【(客户|我方) · [^】]*】\n(?:主题：[^\n]*\n)?([\s\S]*)$/.exec(part))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ who: m[1]!, body: m[2]!.trim() }));
}

/** 网关带回的理由里列出的个人信息（「姓名「Oliver Grant」、订单号「…」」），长的在前，免得先去掉名字留下姓 */
function personalInfoToRemove(request: ChatRequest): string[] {
  const words = request.messages
    .filter((m) => m.role === 'user' && m.content.includes(PERSONAL_INFO_RETRY))
    .flatMap((m) => [...m.content.matchAll(/「([^」]+)」/g)].map((found) => found[1]!));
  return [...new Set(words)].sort((a, b) => b.length - a.length);
}

function withoutWords(text: string, words: readonly string[]): string {
  const removed = words.reduce((rest, word) => rest.replaceAll(word, ''), text);
  return removed.replace(/[ \t]{2,}/g, ' ').trim();
}

function knowledgeDefaults(request: ChatRequest): FakeModelStep | undefined {
  switch (request.tool?.name) {
    case knowledgeClusterSchemaV1.name: {
      const existing = records(untrusted(request, 'existing'));
      const groups = records(untrusted(request, 'candidates')).map((candidate) => {
        const excerpts = strings(candidate.excerpts);
        const known = existing.find((group) =>
          strings(group.excerpts).some((excerpt) => excerpts.includes(excerpt)),
        );
        return {
          name: clip(
            typeof known?.name === 'string' ? known.name : (excerpts[0] ?? '（模拟）'),
            20,
          ),
          candidates: [Number(candidate.no)],
          existing: known ? Number(known.no) : null,
        };
      });
      return { output: { groups } };
    }
    case knowledgeDraftSchemaV1.name: {
      const name = untrusted(request, 'cluster_name');
      const questions = strings(untrusted(request, 'questions'));
      const replies = records(untrusted(request, 'replies'))
        .map((r) => r.reply)
        .filter((r): r is string => typeof r === 'string');
      const lines = [
        ...questions.slice(0, 3).map((q) => `客户问：${q}`),
        ...replies.slice(0, 1).map((r) => `我方回复过：${r}`),
      ];
      return {
        output: {
          layer: 'faq',
          title: clip(typeof name === 'string' && name ? name : '（模拟）', 120),
          body: clip(
            lines.length > 0 ? lines.map((line, i) => `${i + 1}. ${line}`).join('\n') : '（模拟）',
            6000,
          ),
          intents: [],
          usedEntries: [],
        },
      };
    }
    case knowledgeFaqSchemaV1.name: {
      const conversation = untrusted(request, 'conversation');
      const letters = lettersOf(typeof conversation === 'string' ? conversation : '');
      const remove = personalInfoToRemove(request);
      const question = withoutWords(letters.find((l) => l.who === '客户')?.body ?? '', remove);
      const answer = withoutWords(letters.findLast((l) => l.who === '我方')?.body ?? '', remove);
      return {
        output: {
          generalizable: true,
          reason: '（模拟）',
          question: clip(question || '（模拟）', 200),
          answer: clip(answer || '（模拟）', 2000),
          intents: [],
        },
      };
    }
    case knowledgeMergeSchemaV1.name: {
      const existing = untrusted(request, 'existing') as { title?: unknown; body?: unknown } | null;
      const draft = untrusted(request, 'draft') as { title?: unknown; body?: unknown } | null;
      const title = typeof existing?.title === 'string' ? existing.title : '（模拟）';
      const body = typeof existing?.body === 'string' ? existing.body : '';
      const added = typeof draft?.body === 'string' ? draft.body : '';
      return {
        output: {
          title: clip(title, 120),
          body: clip([body, added].filter(Boolean).join('\n\n') || '（模拟）', 6000),
        },
      };
    }
    case knowledgeInstructionsSchemaV1.name:
      return { output: { suggestions: fakeInstructionSuggestions(request) } };
    default:
      return undefined;
  }
}

/** 处理说明里一段的正文（user 消息里「现在的处理说明」那段 JSON，受信内容不编码） */
function currentSection(request: ChatRequest, section: string): string {
  const user = request.messages.find((m) => m.role === 'user')?.content ?? '';
  const found = /现在的处理说明（五段，JSON）：\n(.*)\n/.exec(user);
  try {
    const sections = JSON.parse(found?.[1] ?? '{}') as Record<string, { text?: unknown }>;
    const text = sections[section]?.text;
    return typeof text === 'string' ? text : '';
  } catch {
    return '';
  }
}

function withLine(current: string, line: string): string {
  return current ? `${current}\n${line}` : line;
}

function fakeInstructionSuggestions(request: ChatRequest) {
  const material = records(untrusted(request, 'material'));
  const intent = /^意图：(.+?)（/m.exec(request.messages[0]?.content ?? '')?.[1] ?? '';
  const ticketsOf = (items: Record<string, unknown>[]) => [
    ...new Set(items.map((item) => String(item.ticket))),
  ];
  const suggestions = [];
  // 判成本意图、被改走的：按改成的意图分组
  const away = material.filter(
    (item) => item.type === 'intent_corrected' && item.judgedAs === intent,
  );
  for (const target of [...new Set(away.map((item) => String(item.correctedTo)))]) {
    const items = away.filter((item) => item.correctedTo === target);
    // 材料里的来信是「主题\n正文」：取正文的第一行
    const letter = items[0]?.letter;
    const [subject = '', ...body] = (typeof letter === 'string' ? letter : '').split('\n');
    const first = (body.find((line) => line.trim() !== '') ?? subject).trim();
    // 长的在词边界截断
    const gist = first.length <= 40 ? first : first.slice(0, 40).replace(/\s+\S*$/, '');
    const line = `补一句：像「${gist}」这样的来信，归「${target}」`;
    suggestions.push({
      section: 'applicability',
      category: 'intent_correction',
      change: line,
      revisedText: withLine(currentSection(request, 'applicability'), `${line}。`),
      tickets: ticketsOf(items),
    });
  }
  const modified = material.filter((item) => item.type === 'modified');
  if (modified.length > 0) {
    const line = '承诺照坐席改后发出的写法：写「预计」送达时间，不写「保证」';
    suggestions.push({
      section: 'schemes',
      category: 'commitment',
      change: line,
      revisedText: withLine(currentSection(request, 'schemes'), `${line}。`),
      tickets: ticketsOf(modified),
    });
  }
  const rejected = material.filter((item) => item.type === 'rejected');
  if (rejected.length > 0) {
    const line = '起草前先核对订单与物流事实，取不到的先向客户索要，不凭来信猜测';
    suggestions.push({
      section: 'steps',
      category: 'rejection',
      change: line,
      revisedText: withLine(currentSection(request, 'steps'), `${line}。`),
      tickets: ticketsOf(rejected),
    });
  }
  return suggestions.slice(0, 3);
}

/** 起草、草稿检查、改写与回译（fake-draft.ts）；回译一句也认不出时交回按 JSON Schema 造的值 */
function draftDefaults(request: ChatRequest, user: string): FakeModelStep | undefined {
  switch (request.tool?.name) {
    case draftSchemaV1.name:
      return { output: fakeDraft(user) };
    case draftRewriteSchemaV1.name:
      return { output: fakeDraftRewrite(user) };
    case checkDraftSchemaV1.name:
      return { output: fakeDraftCheck(user) };
    case backTranslateSchemaV1.name: {
      const reply = /<reply>\n([\s\S]*)\n<\/reply>/.exec(user)?.[1] ?? '';
      const backTranslation = fakeBackTranslation(reply);
      return backTranslation === null ? undefined : { output: { backTranslation } };
    }
    default:
      return undefined;
  }
}
