import { createHash } from 'node:crypto';
import {
  draftActionLabels,
  draftVersionLabel,
  intentLabels,
  missingBasisLabels,
  replyCheckItemLabels,
  ticketChannelLabels,
  type DraftActionLine,
  type DraftBasis,
  type DraftCheck,
  type DraftFact,
  type DraftKnowledge,
  type DraftNeed,
  type DraftSource,
  type MissingBasis,
  type MissingBasisReason,
  type MissingFactType,
  type RecommendReason,
  type ReplyCheckFinding,
  type ReplyCheckItem,
  type ReplyLanguage,
  type ReplyType,
  type SendDecision,
  type Site,
  type UnsupportedSentence,
} from '@forcome/contracts';
import type { ModelTry } from '../integration';
import type { KnowledgeHit } from '../knowledge';
import { contextValues, type LetterContext } from './context';
import { verifyBasis } from './draft-basis';
import {
  checksAllPassed,
  draftCheckOf,
  draftRuleFindings,
  type DraftModelFindings,
  type DraftRuleContext,
} from './draft-check';
import {
  confidenceOf,
  decideSendMode,
  LOW_CONFIDENCE,
  recommendVersion,
  SEND_CONFIG_OFF,
  type SendModeInput,
} from './draft-decide';
import { basisCompleteness, type BuiltFacts, type FactEntry } from './draft-facts';
import { parseAmount } from './draft-values';
import {
  ACTION_META,
  allowedActionsOf,
  preconditionFailure,
  type ActionPreconditionFacts,
} from './intent-flow';
import { promptFrom, throwIfAborted } from './model-jobs';
import type { PipelineComputeContext } from './pipeline';
import {
  checkDraftPromptV1,
  checkDraftSchemaV1,
  type CheckDraftOutput,
} from './prompts/check-draft';
import {
  draftPromptV1,
  draftRewritePromptV1,
  draftRewriteSchemaV1,
  draftSchemaV1,
  type DraftOutput,
  type DraftVersionOutput,
} from './prompts/draft';
import type { MissingFact, TriageDecision } from './triage-decide';

/*
 * 计算 ②（规格 4.0 N-S5、4.1 ③e ③f ④ ⑤；合并期待办 21）：只算，不写库、不碰适配器，模型经网关；每次模型调用各占一步（step），
 * 免得一步里有几次调用、看门狗误判。输入是取数一步（draft-fetch.ts）备好的快照。
 * 1. ③e 起草：一次 draft 调用出 3 版（或 1 版加原因；风险工单的参考草稿只出 1 版）。版本数不对、校验不合格由网关带错误重试 1 次，
 *    finish_reason=length 由网关关思考重试 1 次；主备都不可用返回 unavailable（流水线按 E-03 等重试；参考草稿就不起草）。
 * 2. ③f：起草新列出了要查的事实（订单号、下单邮箱，③a 没列过、还没取到订单），链路没过 5 分钟软上限、这封还没补查过 → 返回要补查的项，
 *    外层取完数再调一次（每封最多一次）；什么都没取到的不再起草，接着用这一次的结果。
 * 3. 依据由代码核对（draft-basis.ts），动作只能取主意图允许的、前置条件要成立（intent-flow.ts），不过的是「事实有来源」的硬伤。
 * 4. ④ 检查：规则项由代码判，几版一次 check 调用判模型那三项（draft-check.ts）；不通过的版本按未通过项各改写一次（draft 的 rewrite，
 *    60 秒），改写后的几版再一次 check；软上限到了不再改写。check 不可用只跑规则项。
 * 5. 置信度、推荐版、发送方式五条都是纯函数（draft-decide.ts）；第 2 条命中改为转人工 check_failed。
 */

/** 链路的软上限（规格 4.1：到点后不再开始 ③f 与改写） */
export const DRAFT_SOFT_CAP_MS = 5 * 60_000;
/** 后台改写的单次时限（规格 4.1 ④，写在代码里，不在 P25 另列） */
export const REWRITE_TIMEOUT_MS = 60_000;

/** 补查能查的类型（只读的订单查询）：运单号、配件 SKU 没有能按它查的只读接口，不查、按缺依据处理 */
export const SUPPLEMENT_TYPES: readonly MissingFactType[] = ['order_number', 'order_email'];

/** 要查的一条缺少的事实：类型与在来信里核对过的原文片段 */
export interface LookupFact {
  readonly type: MissingFactType;
  readonly excerpt: string;
}

/** 补查的记录（运行记录的结果里留着，测试与排查看它） */
export interface DraftLookups {
  /** 要查的（③a 列的预取与 ③e 新列的补查） */
  readonly requested: readonly (LookupFact & { readonly stage: 'prefetch' | 'supplement' })[];
  /** 校验过、真去查了的值 */
  readonly queried: readonly string[];
  /** 校验不过、没查的（R-ST-07：别的店铺、别的客户的订单号不查；unavailable 为在本店铺找订单时平台调不通） */
  readonly rejected: readonly {
    readonly type: MissingFactType;
    readonly value: string;
    readonly reason:
      'type' | 'not_found' | 'other_store' | 'other_customer' | 'ambiguous' | 'unavailable';
  }[];
}

/** 取数一步备好的快照（draft-fetch.ts） */
export interface DraftSnapshot {
  /** 意图「需要的信息」（主次意图的并集） */
  readonly needs: readonly DraftNeed[];
  readonly facts: readonly FactEntry[];
  readonly preconditions: ActionPreconditionFacts;
  readonly order:
    { readonly ok: true } | { readonly ok: false; readonly reason: MissingBasisReason };
  readonly tracking: BuiltFacts['tracking'] | null;
  /** 订单金额的币种（取不到为站点的币种） */
  readonly currency: string;
  readonly knowledge: readonly KnowledgeHit[];
  /** 检索清单（knowledge.knowledgeManifest：模式、降级、条目与版本），写进调用记录 */
  readonly knowledgeManifest: Readonly<Record<string, unknown>>;
  readonly rules: DraftRuleContext;
  readonly guard: {
    readonly injectionSuspected: boolean;
    readonly otherOpenTickets: boolean;
    readonly repeatContactCount: number;
  };
  /** 该意图近 30 天的采纳（采纳率因子） */
  readonly adoption: { readonly samples: number; readonly adopted: number };
  readonly lookups: DraftLookups;
}

/** 一版算好的草稿（提交段照着写 ai.draft 一行） */
export interface ComputedVersion {
  readonly versionNo: number;
  readonly label: string;
  readonly scheme: string;
  readonly body: string;
  readonly language: ReplyLanguage;
  readonly replyType: ReplyType;
  readonly commitment: boolean;
  readonly basis: readonly DraftBasis[];
  readonly unsupported: readonly UnsupportedSentence[];
  readonly actionLines: readonly DraftActionLine[];
  readonly check: DraftCheck;
  /** 这一版的依据齐全度（推荐版的第二个比较项） */
  readonly basisScore: number;
}

/** 一组草稿（流水线的 3 版或 1 版，或风险工单的参考草稿）：提交段写库、发送方式按当前值重判用 */
export interface ComputedDrafts {
  readonly kind: 'pipeline' | 'reference';
  readonly source: DraftSource;
  readonly fallbackModel: boolean;
  readonly singleVersionReason: string | null;
  readonly recommendIndex: number;
  readonly recommendReason: RecommendReason;
  readonly uncertainty: { readonly missing: string; readonly nextStep: string } | null;
  readonly facts: readonly DraftFact[];
  readonly knowledge: readonly DraftKnowledge[];
  readonly missingBasis: readonly MissingBasis[];
  /** 依据齐全度（0–1）与置信度（百分数，不显示） */
  readonly completeness: number;
  readonly confidence: number;
  /** 计算 ② 判出的 */
  readonly sendDecision: SendDecision;
  /** 提交段按当前值重判时不变的那几项（N-M1）：配置、R-SD-07 依赖的数据、注入嫌疑由提交段重读 */
  readonly sendInput: Omit<
    SendModeInput,
    'config' | 'sd07' | 'sd07Switches' | 'injectionSuspected'
  > & {
    readonly negative: boolean;
    readonly repeatContactCount: number;
  };
  readonly versions: readonly ComputedVersion[];
  /** 这一组的模型调用（起草、检查、改写） */
  readonly callIds: readonly string[];
  readonly lookups: DraftLookups;
  /** 调用记录的上下文清单（知识条目与版本、订单快照哈希） */
  readonly manifest: Readonly<Record<string, unknown>>;
  /** 提交段记知识缺口要的（R-KB-04）：站点、回复语言、来信正文与到达时刻 */
  readonly letter: {
    readonly site: Site;
    readonly language: ReplyLanguage;
    readonly text: string;
    readonly receivedAt: string;
  };
}

/** 一次起草调用的结果（补查什么都没取到时接着用） */
export interface DraftCall {
  readonly output: DraftOutput;
  readonly fallback: boolean;
  readonly callIds: readonly string[];
}

export type DraftComputeResult =
  | {
      readonly kind: 'supplement';
      readonly items: readonly LookupFact[];
      readonly first: DraftCall;
    }
  | { readonly kind: 'drafts'; readonly drafts: ComputedDrafts }
  | {
      readonly kind: 'unavailable';
      readonly step: string;
      readonly message: string;
      readonly retryAfterMs: number | null;
      readonly tried: readonly ModelTry[];
    };

export interface DraftComputeInput {
  readonly letter: LetterContext;
  readonly decision: TriageDecision;
  readonly snapshot: DraftSnapshot;
  readonly kind: 'pipeline' | 'reference';
  /** 来源（流水线、恢复补跑、上线补跑、风险工单）；备用模型出的流水线草稿改记 fallback_model */
  readonly source: DraftSource;
  /** 软上限的时刻 */
  readonly deadline: Date;
  /** 这封已补查过（③f 每封最多一次） */
  readonly supplemented: boolean;
  /** 补查什么都没取到：接着用第一次起草的结果 */
  readonly reuse?: DraftCall;
  /** 补查后重新起草时，第一次起草的调用（记进这一组的调用） */
  readonly priorCallIds?: readonly string[];
}

// ---------------------------------------------------------------- 提示词的值

/** 回复语言（R-LG-02：首批只有英语、西班牙语；别的语言在 ① 短路已转人工） */
export function replyLanguageOf(language: string): ReplyLanguage {
  return language.toLowerCase().startsWith('es') ? 'es' : 'en';
}

const LANGUAGE_WORDS: Readonly<Record<ReplyLanguage, string>> = {
  en: '英语（en）',
  es: '西班牙语（es，一律 usted 敬语）',
};

/** 事实段：一条一行「F1 [订单] …」；没取到的写明 */
export function factsSegment(facts: readonly DraftFact[]): string {
  if (facts.length === 0) return '没有取到事实';
  return facts.map((fact) => `${fact.id} ${fact.text}`).join('\n');
}

/** 知识段：代码逐条定界（可信段，原样放） */
export function knowledgeSegment(entries: readonly KnowledgeHit[]): string {
  if (entries.length === 0) return '没有可用的知识条目';
  return entries
    .map(
      (hit) =>
        `<entry key="${knowledgeKey(hit)}" title="${hit.title.replaceAll('"', '＂')}">\n${hit.body}\n</entry>`,
    )
    .join('\n');
}

export const knowledgeKey = (hit: Pick<KnowledgeHit, 'id' | 'version'>) =>
  `K${hit.id}@${hit.version}`;

function missingWords(missing: readonly MissingBasis[]): string {
  if (missing.length === 0) return '无';
  return [...new Set(missing.map((m) => missingBasisLabels[m.reason]))].join('、');
}

const MODE_WORDS = {
  pipeline:
    '为这封来信起草回复：按 ① 起草规则，按方案区分出 3 版；只有一种合理方案时出 1 版并写原因。',
  reference:
    '这张工单命中风险信号、已转人工，只起草 1 版参考草稿给坐席参考：致歉与安抚，说明已有专人跟进、会尽快回复；不承诺任何补偿、退款、补发或时限，actions 为空数组；singleReason 写「风险工单只出一版参考草稿」。',
} as const;

/** 起草（与改写）的全部占位值 */
function draftValues(input: DraftComputeInput, now: Date, missing: readonly MissingBasis[]) {
  const { letter, decision, snapshot, kind } = input;
  const allowed = kind === 'reference' ? [] : allowedActionsOf(decision.intent);
  const channel = letter.letter.channel;
  return {
    ...contextValues(letter, now),
    intent_layer: letter.instructions.draftLayer,
    facts: factsSegment(snapshot.facts),
    knowledge: knowledgeSegment(snapshot.knowledge),
    mode: MODE_WORDS[kind],
    intent: decision.intent ? `${decision.intent}（${intentLabels[decision.intent]}）` : '无法识别',
    secondary: decision.secondaryIntent
      ? `${decision.secondaryIntent}（${intentLabels[decision.secondaryIntent]}）`
      : '无',
    language: LANGUAGE_WORDS[replyLanguageOf(decision.language)],
    channel:
      channel === 'amazon'
        ? `${ticketChannelLabels[channel]}买家消息（不写链接、邮箱与表情）`
        : ticketChannelLabels[channel],
    actions:
      allowed.length > 0
        ? allowed.map((action) => `${action}（${draftActionLabels[action]}）`).join('、')
        : '无（actions 为空数组）',
    missing: missingWords(missing),
    materials:
      decision.customerMaterials.length > 0
        ? decision.customerMaterials.map((m) => (m === 'photo' ? '照片' : '视频')).join('、')
        : '无',
  };
}

// ---------------------------------------------------------------- 一版的核对

interface Verified {
  readonly output: DraftVersionOutput;
  readonly basis: DraftBasis[];
  readonly unsupported: UnsupportedSentence[];
  readonly actionLines: DraftActionLine[];
  /** 代码核对出的「事实有来源」硬伤 */
  readonly faults: ReplyCheckFinding[];
  readonly rules: ReturnType<typeof draftRuleFindings>;
}

const SITE_CURRENCY: Readonly<Record<Site, string>> = { US: 'USD', CA: 'CAD', MX: 'MXN' };
export const siteCurrency = (site: Site) => SITE_CURRENCY[site];

/** 依据、动作与规则项（模型项之外的都在这里） */
function verifyVersion(input: DraftComputeInput, output: DraftVersionOutput): Verified {
  const { snapshot, decision, letter } = input;
  const body = output.body.trim();
  const language = replyLanguageOf(decision.language);
  const allowed = input.kind === 'reference' ? [] : allowedActionsOf(decision.intent);
  const faults: ReplyCheckFinding[] = [];
  // 动作只能取主意图允许的（不允许的不成行）；前置条件不成立的留着行、记硬伤（改写时改掉）
  const kept = output.actions.filter((line) => {
    if (allowed.includes(line.action)) return true;
    faults.push({
      excerpt: draftActionLabels[line.action],
      reason: `「${draftActionLabels[line.action]}」不是这个意图允许的动作`,
    });
    return false;
  });
  const result = verifyBasis({
    body,
    language,
    site: letter.store.site,
    annotations: output.sentences,
    facts: snapshot.facts,
    knowledge: snapshot.knowledge.map((hit) => ({ key: knowledgeKey(hit), body: hit.body })),
    lineIds: kept.map((line) => line.id),
    letterText: `${letter.letter.subject}\n${letter.letter.body}`,
  });
  faults.push(...result.faults);
  const actionLines = kept.map((line): DraftActionLine => {
    const meta = ACTION_META[line.action];
    const amount = line.amount === null ? null : parseAmount(line.amount);
    const failure =
      decision.intent === null
        ? null
        : preconditionFailure(line.action, decision.intent, snapshot.preconditions, amount);
    const claims = result.claims.get(line.id) ?? [];
    if (failure) {
      const sentence = claims[0]
        ? body.slice(claims[0].start, claims[0].end)
        : draftActionLabels[line.action];
      faults.push({ excerpt: sentence, reason: failure });
    }
    return {
      id: line.id,
      action: line.action,
      group: meta.group,
      executor: meta.executor,
      target: line.target,
      amount: line.amount === null ? null : { amount: line.amount, currency: snapshot.currency },
      claims,
    };
  });
  return {
    output: { ...output, body },
    basis: result.basis,
    unsupported: result.unsupported,
    actionLines,
    faults,
    rules: draftRuleFindings(body, snapshot.rules),
  };
}

/** 一版引用的依据盖住了几项「需要的信息」（推荐版的依据齐全度） */
function basisScoreOf(verified: Verified, snapshot: DraftSnapshot): number {
  if (snapshot.needs.length === 0) return 1;
  const refs = new Set(verified.basis.flatMap((b) => b.refs));
  const sources = new Set(
    snapshot.facts.filter((fact) => refs.has(fact.id)).map((fact) => fact.source),
  );
  const covered = snapshot.needs.filter((need) => {
    if (need === 'knowledge') return [...refs].some((ref) => ref.startsWith('K'));
    if (need === 'tracking') return sources.has('tracking');
    return [...sources].some((source) => source !== 'tracking');
  });
  return covered.length / snapshot.needs.length;
}

// ---------------------------------------------------------------- 模型调用

function manifestOf(letter: LetterContext, snapshot: DraftSnapshot): Record<string, unknown> {
  const facts = snapshot.facts.map(({ values: _values, ...fact }) => fact);
  return {
    // 这次计算开始时该店铺生效的处理说明用了哪些版本（合并期待办 43）
    instructions: letter.instructions.draftManifest,
    knowledge: snapshot.knowledgeManifest,
    facts: {
      ids: facts.map((fact) => fact.id),
      hash: createHash('sha256').update(JSON.stringify(facts)).digest('hex'),
    },
  };
}

function callContext(
  context: PipelineComputeContext,
  letter: LetterContext,
  snapshot: DraftSnapshot,
) {
  const { run } = context;
  return {
    ticketId: run.ticketId,
    messageId: run.messageId,
    pipelineRunId: run.id,
    manifest: manifestOf(letter, snapshot),
  };
}

/** 一版给 check 与改写看的样子：字母、方案名、正文、逐句标注与动作行 */
function versionView(label: string, verified: Verified) {
  return {
    label,
    scheme: verified.output.scheme,
    replyType: verified.output.replyType,
    commitment: verified.output.commitment,
    body: verified.output.body,
    sentences: verified.output.sentences,
    actions: verified.actionLines.map((line) => ({
      id: line.id,
      action: line.action,
      group: line.group,
      target: line.target,
      amount: line.amount,
    })),
  };
}

/** 几版一次 check（规格 4.1 ④）；不可用为 null（只跑规则项） */
async function checkModel(
  context: PipelineComputeContext,
  input: DraftComputeInput,
  step: string,
  versions: readonly { readonly label: string; readonly verified: Verified }[],
  callIds: string[],
): Promise<Map<string, DraftModelFindings> | null> {
  const { letter, decision, snapshot } = input;
  const now = context.runtime.clock.now();
  const outcome = await context.step(step, () =>
    context.gateway.callModel('check', {
      attempt: context.run.modelAttempt,
      signal: context.signal,
      context: callContext(context, letter, snapshot),
      prompt: (v) =>
        promptFrom([checkDraftPromptV1], [checkDraftSchemaV1], 'check', v, (tool) => ({
          ...contextValues(letter, now),
          intent_layer: letter.instructions.draftLayer,
          tool,
          facts: factsSegment(snapshot.facts),
          knowledge: knowledgeSegment(snapshot.knowledge),
          drafts: JSON.stringify(versions.map((v) => versionView(v.label, v.verified))),
          intent: decision.intent ? intentLabels[decision.intent] : '无法识别',
          channel: ticketChannelLabels[letter.letter.channel],
        })),
    }),
  );
  throwIfAborted(outcome);
  callIds.push(...outcome.callIds);
  if (!outcome.ok) {
    context.logger.info(
      { runId: context.run.id, reason: outcome.reason },
      '草稿检查：check 不可用，只跑规则项（坐席勾选确认）',
    );
    return null;
  }
  return findingsByLabel(outcome.output, versions);
}

/** check 的结果对到各版：标出的句子要在那一版正文里（对不上的不算） */
function findingsByLabel(
  output: CheckDraftOutput,
  versions: readonly { readonly label: string; readonly verified: Verified }[],
): Map<string, DraftModelFindings> {
  const norm = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
  const result = new Map<string, DraftModelFindings>();
  for (const { label, verified } of versions) {
    const body = norm(verified.output.body);
    const entry = output.versions.find((v) => v.label === label);
    const keep = (list: readonly { sentence: string; reason: string }[] = []) =>
      list
        .map((f) => ({ excerpt: f.sentence.trim(), reason: f.reason.trim() }))
        .filter((f) => f.excerpt.length > 0 && body.includes(norm(f.excerpt)));
    result.set(label, {
      policy: keep(entry?.policy),
      facts: [...keep(entry?.unlabeled), ...keep(entry?.tense)],
    });
  }
  return result;
}

/** 改写一版：只带没过的项与标出的句子（规格 4.1 ④） */
async function rewriteVersion(
  context: PipelineComputeContext,
  input: DraftComputeInput,
  label: string,
  verified: Verified,
  check: DraftCheck,
  missing: readonly MissingBasis[],
  callIds: string[],
): Promise<DraftVersionOutput | null> {
  const now = context.runtime.clock.now();
  const problems = check.items
    .filter((item) => item.status === 'failed')
    .map((item) => ({ item: replyCheckItemLabels[item.item], findings: item.findings }));
  const outcome = await context.step(`draft_rewrite_${label}`, () =>
    context.gateway.callModel('draft', {
      attempt: context.run.modelAttempt,
      signal: context.signal,
      timeoutMs: REWRITE_TIMEOUT_MS,
      context: callContext(context, input.letter, input.snapshot),
      prompt: (v) =>
        promptFrom([draftRewritePromptV1], [draftRewriteSchemaV1], 'draft', v, (tool) => ({
          ...draftValues(input, now, missing),
          tool,
          draft: JSON.stringify(versionView(label, verified)),
          problems: JSON.stringify(problems),
        })),
    }),
  );
  throwIfAborted(outcome);
  callIds.push(...outcome.callIds);
  return outcome.ok ? outcome.output.version : null;
}

// ---------------------------------------------------------------- 计算 ②

const normalized = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * ③e 新列出的、能补查的缺少的事实（见文件头 2）：类型能查、原文片段确实在本封来信里（对不上的是模型编的，不查）、③a 没列过、
 * 还没取到订单、意图要订单或物流
 */
export function supplementItems(
  output: DraftOutput,
  decision: Pick<TriageDecision, 'missingFacts'>,
  snapshot: Pick<DraftSnapshot, 'needs' | 'order' | 'lookups'>,
  letterText: string,
): LookupFact[] {
  if (snapshot.order.ok) return [];
  if (!snapshot.needs.some((need) => need === 'order' || need === 'tracking')) return [];
  const key = (fact: LookupFact) => `${fact.type}:${normalized(fact.excerpt)}`;
  const known = new Set(
    [...lookupFactsOf(decision.missingFacts), ...snapshot.lookups.requested].map(key),
  );
  const letter = normalized(letterText);
  const items = new Map<string, LookupFact>();
  for (const version of output.versions) {
    for (const fact of version.missingFacts) {
      const excerpt = fact.excerpt.trim();
      if (!SUPPLEMENT_TYPES.includes(fact.type) || !excerpt) continue;
      if (!letter.includes(normalized(excerpt))) continue;
      const item = { type: fact.type, excerpt };
      if (!known.has(key(item))) items.set(key(item), item);
    }
  }
  return [...items.values()];
}

/** ③a 列的缺少的事实里能查的（原文片段核对过、类型能查） */
export function lookupFactsOf(facts: readonly MissingFact[]): LookupFact[] {
  return facts.flatMap((fact) =>
    fact.excerpt && SUPPLEMENT_TYPES.includes(fact.type)
      ? [{ type: fact.type, excerpt: fact.excerpt }]
      : [],
  );
}

/** 计算 ②（见文件头） */
export async function computeDrafts(
  context: PipelineComputeContext,
  input: DraftComputeInput,
): Promise<DraftComputeResult> {
  const { snapshot, decision, letter, kind } = input;
  const callIds: string[] = [...(input.priorCallIds ?? [])];
  const now = () => context.runtime.clock.now();
  const pastCap = () => now().getTime() >= input.deadline.getTime();
  const completeness = completenessOf(snapshot);
  const missing = completeness.missing;

  // ③e 起草（补查什么都没取到时接着用上一次的）
  let call = input.reuse ?? null;
  if (!call) {
    const step = input.supplemented ? 'draft_supplemented' : 'draft';
    const at = now();
    const outcome = await context.step(step, () =>
      context.gateway.callModel('draft', {
        attempt: context.run.modelAttempt,
        signal: context.signal,
        context: callContext(context, letter, snapshot),
        prompt: (v) =>
          promptFrom([draftPromptV1], [draftSchemaV1], 'draft', v, (tool) => ({
            ...draftValues(input, at, missing),
            tool,
          })),
      }),
    );
    throwIfAborted(outcome);
    if (!outcome.ok) {
      return {
        kind: 'unavailable',
        step,
        message: outcome.message,
        retryAfterMs: outcome.retryAfterMs,
        tried: outcome.tried,
      };
    }
    call = { output: outcome.output, fallback: outcome.fallback, callIds: outcome.callIds };
  }
  callIds.push(...call.callIds);

  // ③f：要补查的交给外层（每封最多一次，软上限到了不做）
  if (kind === 'pipeline' && !input.supplemented && !pastCap()) {
    const items = supplementItems(
      call.output,
      decision,
      snapshot,
      `${letter.letter.subject}\n${letter.letter.body}`,
    );
    if (items.length > 0) return { kind: 'supplement', items, first: call };
  }

  const outputs = kind === 'reference' ? call.output.versions.slice(0, 1) : call.output.versions;
  let verified = outputs.map((output) => verifyVersion(input, output));
  const labels = verified.map((_, i) => draftVersionLabel(i + 1));

  // ④ 检查：几版一次 check；不过的各改写一次（只带没过的项），改写后的几版再一次 check
  const model = await checkModel(
    context,
    input,
    'check',
    verified.map((v, i) => ({ label: labels[i]!, verified: v })),
    callIds,
  );
  let checks = verified.map((v, i) =>
    draftCheckOf({
      rules: v.rules,
      facts: v.faults,
      model: model ? model.get(labels[i]!)! : null,
      rewrite: null,
    }),
  );
  const failed = checks.flatMap((check, i) => (check.verdict === 'failed' ? [i] : []));
  if (failed.length > 0 && !pastCap()) {
    const rewritten = new Map<
      number,
      { verified: Verified; before: DraftCheck; bodyBefore: string }
    >();
    for (const i of failed) {
      const output = await rewriteVersion(
        context,
        input,
        labels[i]!,
        verified[i]!,
        checks[i]!,
        missing,
        callIds,
      );
      if (output) {
        rewritten.set(i, {
          verified: verifyVersion(input, output),
          before: checks[i]!,
          bodyBefore: verified[i]!.output.body,
        });
      }
    }
    if (rewritten.size > 0) {
      const entries = [...rewritten.entries()];
      const recheck = await checkModel(
        context,
        input,
        'check_rewrite',
        entries.map(([i, r]) => ({ label: labels[i]!, verified: r.verified })),
        callIds,
      );
      verified = verified.map((v, i) => rewritten.get(i)?.verified ?? v);
      checks = checks.map((check, i) => {
        const r = rewritten.get(i);
        if (!r) return check;
        const failedItems = r.before.items.filter((item) => item.status === 'failed');
        return draftCheckOf({
          rules: r.verified.rules,
          facts: r.verified.faults,
          model: recheck ? recheck.get(labels[i]!)! : null,
          rewrite: {
            before: r.bodyBefore,
            items: failedItems.map((item) => item.item),
            findings: failedItems.flatMap((item) => item.findings),
          },
        });
      });
    }
  }

  // ⑤ 置信度、推荐版、发送方式
  const language = replyLanguageOf(decision.language);
  const versions = verified.map((v, i): ComputedVersion => ({
    versionNo: i + 1,
    label: labels[i]!,
    scheme: v.output.scheme,
    body: v.output.body,
    language,
    replyType: v.output.replyType,
    commitment: v.output.commitment,
    basis: v.basis,
    unsupported: v.unsupported,
    actionLines: v.actionLines,
    check: checks[i]!,
    basisScore: basisScoreOf(v, snapshot),
  }));
  const recommended = recommendVersion(
    versions.map((v) => ({ checkPassed: v.check.verdict === 'passed', basisScore: v.basisScore })),
  );
  const confidence = confidenceOf({
    completeness: completeness.ratio,
    adoption: snapshot.adoption,
    consistency: decision.consistency,
  });
  const source: DraftSource =
    kind === 'pipeline' && call.fallback ? 'fallback_model' : input.source;
  const rec = versions[recommended.index]!;
  const sendInput: ComputedDrafts['sendInput'] = {
    handoff: null,
    source,
    fallbackModel: call.fallback,
    confidence,
    basisComplete: completeness.ratio === 1,
    recommended: {
      label: rec.label,
      failedItems: failedItemsOf(rec.check),
      checksAllPassed: checksAllPassed(rec.check),
      rewritten: rec.check.rewrite !== null,
      commitment: rec.commitment,
      approvalActions: rec.actionLines.filter((l) => l.group === 'approval').map((l) => l.action),
      afterSend: rec.actionLines
        .filter((l) => l.group === 'after_send')
        .map((l) => ({ action: l.action, executor: l.executor })),
    },
    intent: decision.intent,
    negative: decision.sentiment === 'negative',
    repeatContactCount: snapshot.guard.repeatContactCount,
  };
  const sendDecision = decideSendMode(
    sendModeInputOf(sendInput, {
      config: SEND_CONFIG_OFF,
      injectionSuspected: snapshot.guard.injectionSuspected,
      otherOpenTickets: snapshot.guard.otherOpenTickets,
    }),
  );
  const uncertainty =
    confidence >= LOW_CONFIDENCE
      ? null
      : (call.output.uncertainty ?? {
          missing: missing.length > 0 ? missingWords(missing) : '依据不足以给出可靠答复',
          nextStep: missing.some((m) => m.need === 'order')
            ? '先向客户要订单号与下单邮箱'
            : '核对依据后再发，或改为人工回复',
        });
  return {
    kind: 'drafts',
    drafts: {
      kind,
      source,
      fallbackModel: call.fallback,
      singleVersionReason:
        versions.length === 1
          ? call.output.singleReason?.trim() ||
            (kind === 'reference' ? '风险工单只出一版参考草稿' : null)
          : null,
      recommendIndex: recommended.index,
      recommendReason: recommended.reason,
      uncertainty,
      facts: snapshot.facts.map(({ values: _values, ...fact }) => fact),
      knowledge: snapshot.knowledge.map((hit) => ({
        key: knowledgeKey(hit),
        id: hit.id,
        version: hit.version,
        title: hit.title,
      })),
      missingBasis: missing,
      completeness: completeness.ratio,
      confidence,
      sendDecision,
      sendInput,
      versions,
      callIds,
      lookups: snapshot.lookups,
      manifest: manifestOf(letter, snapshot),
      letter: {
        site: letter.store.site,
        language,
        text: letter.letter.body,
        receivedAt: letter.letter.receivedAt.toISOString(),
      },
    },
  };
}

function failedItemsOf(check: DraftCheck): ReplyCheckItem[] {
  return check.items.filter((item) => item.status === 'failed').map((item) => item.item);
}

/** 依据齐全度与标黄项（draft-facts.ts 的 basisCompleteness 按快照算） */
function completenessOf(snapshot: DraftSnapshot) {
  return basisCompleteness(snapshot.needs, {
    order: snapshot.order,
    tracking: snapshot.tracking,
    knowledge: snapshot.knowledge.length,
  });
}

/** 发送方式的输入：计算 ② 与提交段（按当前值）同一个拼法 */
export function sendModeInputOf(
  input: ComputedDrafts['sendInput'],
  current: {
    readonly config: SendModeInput['config'];
    readonly injectionSuspected: boolean;
    readonly otherOpenTickets: boolean;
    /** R-SD-07 三个开关（P19 第 47 张建表前默认全开） */
    readonly switches?: SendModeInput['sd07Switches'];
  },
): SendModeInput {
  const { negative, repeatContactCount, ...rest } = input;
  return {
    ...rest,
    config: current.config,
    sd07: {
      negative,
      otherOpenTickets: current.otherOpenTickets,
      repeatOnce: repeatContactCount === 1,
    },
    sd07Switches: current.switches ?? { negative: true, otherOpenTickets: true, repeatOnce: true },
    injectionSuspected: current.injectionSuspected,
  };
}

/** 第 2 条转人工的说明（横幅「回复检查「不越政策」改写一次后仍未通过…」里的那段） */
export function checkFailedNote(items: readonly ReplyCheckItem[]): string {
  return items.map((item) => `「${replyCheckItemLabels[item]}」`).join('');
}

/** 运行记录结果里草稿那一段（排查与测试看：几版、推荐、置信度、依据齐全度、标黄、补查、各版的检查与发送方式） */
export function draftSummary(drafts: ComputedDrafts): Record<string, unknown> {
  return {
    kind: drafts.kind,
    source: drafts.source,
    fallbackModel: drafts.fallbackModel,
    versions: drafts.versions.map((v) => ({
      label: v.label,
      verdict: v.check.verdict,
      rewritten: v.check.rewrite !== null,
      failed: failedItemsOf(v.check),
    })),
    recommended: drafts.versions[drafts.recommendIndex]?.label ?? null,
    recommendReason: drafts.recommendReason,
    confidence: drafts.confidence,
    completeness: drafts.completeness,
    missingBasis: drafts.missingBasis,
    lookups: drafts.lookups,
    sendDecision: drafts.sendDecision,
  };
}
