import {
  intentLabels,
  intents,
  platformLabels,
  storeOverridableSections,
  type ConfigScope,
  type InstructionExample,
  type InstructionOverrides,
  type InstructionSection,
  type InstructionSections,
  type Intent,
  type Platform,
  type StoreOverridableSection,
} from '@forcome/contracts';
import { pickNearest, type ScopedStore } from '../core';
import { INTENT_FLOWS } from './intent-flow';
import { INTENT_GUIDES } from './intent-guide';
import { escapeDelimiter } from './prompts/registry';

/*
 * 处理说明的取值（P19「处理说明」K21，PRD R-ST-04；规格 3.8、4.1 ③；合并期待办 43；ADR 0014 修订「第 32 片落地」）。全是纯函数：
 * - 全局：五段与正反例取全局在用的版本；还没发布过的意图用代码里的初稿（initialInstructions：INTENT_GUIDES 的适用与不适用、正反例，
 *   INTENT_FLOWS 的方案；其余三段为空）。
 * - 覆盖：平台与店铺只能补充四段（处理步骤、何时给哪种方案、3 版草稿如何区分、语气与禁忌）。每段在盖得住这个店铺的覆盖里按
 *   店铺 > 平台取一个（core 的 pickNearest，同 R-ST-04 其他配置的层次），接在全局那段之后：
 *   「全局正文\n本店铺（店铺名）的口径，与上文冲突时以此为准：……」（平台层写「本平台（亚马逊）的口径……」）。按段补充、不替换：
 *   全局那段以后改了，店铺自动跟上；店铺要整段不同就写「本店铺不适用上文的…，改为…」（协调者 2026-12-11 定）。
 * - 「适用与不适用」与正反例只能全局：分诊的意图层各店铺一样，只有起草的意图层按店铺取。
 * 处理说明是客服主管写的受信内容，进 system；仍按段定界（<instructions>，正文里同名标签转义），免得一段里的尖括号打乱分段。
 */

/** 一个意图的全局处理说明：五段与正反例 */
export interface IntentInstructions {
  readonly sections: InstructionSections;
  readonly examples: readonly InstructionExample[];
}

/**
 * 意图层的拼法版本（intentLayer、draftIntentLayer、composeSection、delimitInstructions 的写法）：改了拼法加一，进意图的哈希
 * （intent-hashes.ts），发版后按变了的意图暂停（第 45 张）
 */
export const INTENT_LAYER_FORMAT = 1;

/** 起草的意图层用到的四段（「适用与不适用」只给分诊） */
export const DRAFT_LAYER_SECTIONS: readonly StoreOverridableSection[] = storeOverridableSections;

const INSTRUCTIONS_TAG = 'instructions';

/** 处理说明的定界：<instructions> 包起来，正文里同名标签转义 */
export function delimitInstructions(text: string): string {
  return `<${INSTRUCTIONS_TAG}>\n${escapeDelimiter(text.replace(/\r\n?/g, '\n'), INSTRUCTIONS_TAG)}\n</${INSTRUCTIONS_TAG}>`;
}

/** 初稿里提到别的意图写意图代码（给分诊模型看的写法），P19 上给客服主管看写成「中文名」（原型 K21「归「到货问题」」） */
const INTENT_KEY = new RegExp(` ?\\b(${intents.join('|')})\\b ?`, 'g');
const withIntentLabels = (text: string) =>
  text.replace(INTENT_KEY, (_, key: string) => `「${intentLabels[key as Intent]}」`);

/** 代码里的初稿：还没发布过的意图用它（全局草稿也从它起） */
export function initialInstructions(intent: Intent): IntentInstructions {
  const guide = INTENT_GUIDES[intent];
  const { counterExample } = guide;
  return {
    sections: {
      applicability: withIntentLabels(`适用：${guide.applies}\n不适用：${guide.excludes}`),
      steps: '',
      schemes: INTENT_FLOWS[intent].schemes,
      versions: '',
      tone: '',
    },
    examples: [
      ...guide.examples.map((text) => ({
        kind: 'positive' as const,
        text,
        intent,
        note: null,
        ticketNumber: null,
      })),
      {
        kind: 'negative' as const,
        text: counterExample.text,
        intent: counterExample.intent,
        note: counterExample.note ?? null,
        ticketNumber: null,
      },
    ],
  };
}

/** 一个范围（平台或店铺）在用的覆盖 */
export interface ScopedOverride {
  readonly scope: ConfigScope;
  /** 发布时刻（同一层有几条时取最晚的） */
  readonly updatedAt: Date;
  /** 店铺名或平台名（拼补充那句用） */
  readonly label: string;
  readonly overrides: InstructionOverrides;
}

/** 一段的补充：哪一层、谁的、写了什么 */
export interface SectionSupplement {
  readonly layer: 'platform' | 'store';
  readonly label: string;
  readonly text: string;
}

/** 补充那一句的开头（协调者 2026-12-11 定的措辞） */
export function supplementHead(supplement: Pick<SectionSupplement, 'layer' | 'label'>): string {
  return supplement.layer === 'store'
    ? `本店铺（${supplement.label}）的口径，与上文冲突时以此为准：`
    : `本平台（${supplement.label}）的口径，与上文冲突时以此为准：`;
}

/** 一段拼好的正文：全局正文，再接补充（全局为空时只有补充） */
export function composeSection(global: string, supplement: SectionSupplement | null): string {
  if (!supplement) return global;
  const line = `${supplementHead(supplement)}${supplement.text}`;
  return global ? `${global}\n${line}` : line;
}

/** 一个店铺拿到的一个意图的处理说明：五段拼好的正文与各段的补充来源 */
export interface ResolvedInstructions {
  readonly sections: InstructionSections;
  readonly supplements: Readonly<Partial<Record<StoreOverridableSection, SectionSupplement>>>;
}

/** 平台层覆盖的标签：平台的中文名 */
export function platformScopeLabel(platform: Platform): string {
  return platformLabels[platform];
}

/**
 * 三层取值（R-ST-04）：全局五段为底，四段各自在盖得住这个店铺的覆盖里取最近一层（店铺 > 平台），接在全局那段之后。
 * 覆盖里这一段为 null（没覆盖）的不参与这一段的取值
 */
export function resolveInstructions(
  global: IntentInstructions,
  overrides: readonly ScopedOverride[],
  store: ScopedStore,
): ResolvedInstructions {
  const sections: Record<InstructionSection, string> = { ...global.sections };
  const supplements: Partial<Record<StoreOverridableSection, SectionSupplement>> = {};
  for (const section of storeOverridableSections) {
    const nearest = pickNearest(
      overrides.filter((item) => item.overrides[section] !== null),
      store,
    );
    const text = nearest?.overrides[section];
    if (!nearest || text === null || text === undefined) continue;
    const supplement: SectionSupplement = {
      layer: nearest.scope.storeIds.length > 0 ? 'store' : 'platform',
      label: nearest.label,
      text,
    };
    supplements[section] = supplement;
    sections[section] = composeSection(global.sections[section], supplement);
  }
  return { sections, supplements };
}

/** 版本的生效区间（发布时刻、被取代的时刻） */
export interface PublishedSpan {
  readonly publishedAt: Date;
  readonly supersededAt: Date | null;
}

/** 某一时刻生效的那个版本：发布时刻不晚于它、被取代的时刻晚于它（或还在用）；那时还没发布过为 null */
export function effectiveAt<T extends PublishedSpan>(versions: readonly T[], at: Date): T | null {
  return (
    versions.find((v) => v.publishedAt <= at && (v.supersededAt === null || v.supersededAt > at)) ??
    null
  );
}

/** 十二个意图各取一份（按意图的顺序） */
export function byIntent<T>(of: (intent: Intent) => T): Record<Intent, T> {
  return Object.fromEntries(intents.map((intent) => [intent, of(intent)])) as Record<Intent, T>;
}
