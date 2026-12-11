import { readFileSync } from 'node:fs';
import {
  ALL_INTENTS_LABEL,
  assetMessages,
  gapReasonLabels,
  knowledgeLayerLabels,
} from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import {
  ASSET_DRAWER,
  ASSETS,
  COLUMNS,
  createButtonLabel,
  ENTRY_DRAWER,
  EXPIRING,
  FAQ_DRAWER,
  FILTERS,
  GAP_CARD,
  GAPS,
  INTENT_FILTER,
  LINK_PICKER,
  PAGE_DESCRIPTION,
  PAGE_TITLE,
  PREVIEW,
  REVIEW,
  REVIEW_CARD,
  REVIEW_EMPTY,
  SIDEBAR,
  TABS,
} from './p16-copy';

/*
 * P16 知识库的界面文案与原型逐字一致（CLAUDE.md「文案逐字照原型」，合并期待办 20）：读原型生成物 KnowledgeBase（P16 整页）、
 * StatesAdmin（K2、K11、K12、K13）与 StatesAdminAI（K29）。画面文字不带 PRD 规则号（docs/agents/prototype.md）：
 * 素材库说明与上传素材抽屉的说明去掉「（R-CC）」后核对。代理自拟的几句（登记在 prototype.md）不在这里核对。
 */

const read = (path: string) =>
  readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8');
const KB = read('design/KnowledgeBase.dc.html');
const ADMIN = read('design/StatesAdmin.dc.html');
const AI = read('design/StatesAdminAI.dc.html');
const withoutRuleCodes = (html: string) => html.replace(/（R-[A-Z]{2,3}(-\d{2})?）/g, '');

/** 原型里有这段界面文字，且是一个元素的完整文本 */
function expectText(html: string, text: string) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(`>${text}<`), `原型里没有「${text}」`).toBe(true);
}

describe('P16 页头、页签与左栏（KnowledgeBase）', () => {
  it('标题、说明、新建按钮（售后负责人写「新建排查树」）', () => {
    expectText(KB, PAGE_TITLE);
    expectText(KB, PAGE_DESCRIPTION);
    expect(KB.includes(createButtonLabel(['faq', 'policy']))).toBe(true);
    expect(AI.includes(createButtonLabel(['troubleshooting']))).toBe(true);
  });

  it('页签', () => {
    for (const label of Object.values(TABS)) expectText(KB, label);
  });

  it('分类与有效期', () => {
    for (const label of Object.values(SIDEBAR)) expectText(KB, label);
    for (const label of Object.values(knowledgeLayerLabels)) expectText(KB, label);
  });

  it('即将过期横幅（一条时）', () => {
    expectText(KB, EXPIRING.title(1));
    expectText(
      KB,
      EXPIRING.description(
        { title: 'Q3 促销运费政策', validUntil: '2026-09-15', ownerName: '周敏' },
        1,
      ),
    );
    expectText(KB, EXPIRING.renew);
    expectText(KB, EXPIRING.archive);
  });

  it('待审核与知识缺口两张摘要卡', () => {
    for (const text of [REVIEW_CARD.title, REVIEW_CARD.mine, REVIEW_CARD.go]) expectText(KB, text);
    expectText(KB, GAP_CARD.clusters(3));
    expectText(KB, GAP_CARD.all);
    expectText(KB, GAP_CARD.note);
  });

  it('筛选行与表头', () => {
    expect(
      KB.includes(`placeholder="${FILTERS.search}"`) || KB.includes(`>${FILTERS.search}<`),
    ).toBe(true);
    for (const text of [FILTERS.store, FILTERS.language, FILTERS.channel, FILTERS.state]) {
      expectText(KB, text);
    }
    for (const text of Object.values(COLUMNS)) expectText(KB, text);
  });

  it('右栏预览', () => {
    for (const text of [
      PREVIEW.summary,
      PREVIEW.scope,
      PREVIEW.hits,
      PREVIEW.citations,
      PREVIEW.edit,
      PREVIEW.archive,
      PREVIEW.full,
    ]) {
      expectText(KB, text);
    }
  });
});

describe('K29 知识库的补充（StatesAdminAI）', () => {
  it('① 意图筛选', () => {
    expectText(AI, `${FILTERS.intent}：`);
    expect(
      AI.includes(`placeholder="${INTENT_FILTER.search}"`) ||
        AI.includes(`>${INTENT_FILTER.search}<`),
    ).toBe(true);
    expect(AI.includes(INTENT_FILTER.note)).toBe(true);
    expectText(AI, INTENT_FILTER.clear);
    expectText(AI, INTENT_FILTER.apply);
  });

  it('② 编辑条目抽屉', () => {
    expectText(AI, ENTRY_DRAWER.editTitle);
    expectText(AI, ENTRY_DRAWER.description);
    for (const label of Object.values(ENTRY_DRAWER.labels)) expectText(AI, label);
    expectText(AI, ENTRY_DRAWER.validUntilHint);
    expectText(AI, ENTRY_DRAWER.intentsHint);
    expectText(AI, ENTRY_DRAWER.cancel);
    expectText(AI, ENTRY_DRAWER.save);
  });

  it('④ 关联已有条目与无需处理的撤销浮层', () => {
    expect(read('design/spec/pages/states_admin_ai.py')).toContain(
      `search_box('${LINK_PICKER.search}'`,
    );
    expectText(AI, LINK_PICKER.note);
    expectText(AI, LINK_PICKER.cancel);
    expectText(AI, LINK_PICKER.confirm);
    expectText(AI, GAPS.dismissed('墨西哥站亚马逊退货退款到账时间'));
    expectText(AI, GAPS.dismissedDescription);
  });

  it('⑤ 标记为 FAQ 候选', () => {
    expectText(AI, FAQ_DRAWER.menu);
    // 徽标里的 ✦ 界面上画成 Sparkles 图标
    expectText(AI, `✦ ${FAQ_DRAWER.aiBadge}`);
    expectText(AI, FAQ_DRAWER.basis('09-10 09:05', '本工单来信与李婷的回复'));
    for (const text of [FAQ_DRAWER.question, FAQ_DRAWER.answer, FAQ_DRAWER.layer])
      expectText(AI, text);
    expectText(AI, FAQ_DRAWER.note('knowledge_owner', ['赵倩']));
    expectText(AI, FAQ_DRAWER.cancel);
    expectText(AI, FAQ_DRAWER.submit);
  });

  it('⑥ 上传素材抽屉（说明去掉规则号）', () => {
    const html = withoutRuleCodes(AI);
    expectText(html, ASSET_DRAWER.createTitle);
    expectText(html, ASSET_DRAWER.description);
    expectText(html, ASSET_DRAWER.name);
    expectText(html, ASSET_DRAWER.steps);
    expectText(html, ASSET_DRAWER.stepsHint);
    expectText(html, ASSET_DRAWER.uploaded('step1.jpg'));
    expectText(html, ASSET_DRAWER.missing);
    expect(html.includes(ASSET_DRAWER.addStep)).toBe(true);
    expectText(html, ASSET_DRAWER.channels);
    expectText(html, ASSET_DRAWER.channelsHint);
    expectText(html, ASSET_DRAWER.stores);
    expect(html.includes(assetMessages.missingImage(3))).toBe(true);
  });
});

describe('K2、K11–K13（StatesAdmin）', () => {
  it('K2 待审核为空', () => {
    expectText(ADMIN, REVIEW_EMPTY.title);
    expectText(ADMIN, REVIEW_EMPTY.description);
    // 按钮「查看知识缺口 5」：缺口数直接写在按钮文字里
    expectText(ADMIN, REVIEW_EMPTY.gaps(5));
    expectText(ADMIN, REVIEW_EMPTY.faq);
  });

  it('K11 素材库（说明去掉规则号）', () => {
    const html = withoutRuleCodes(ADMIN);
    expect(ADMIN.includes(`>${ASSETS.note}<`)).toBe(false);
    expectText(html, ASSETS.note);
    expect(html.includes(ASSETS.search)).toBe(true);
    expect(html.includes(ASSETS.upload)).toBe(true);
    expectText(html, ASSETS.uses(15));
    expectText(html, ASSETS.picture);
    expectText(html, ASSETS.plain);
    expectText(html, ASSETS.email);
    expectText(html, ASSETS.amazon);
    expectText(html, ASSETS.meta('IMG-V2-014', 4));
    expectText(html, ASSETS.synced);
  });

  it('K12 待审核', () => {
    for (const text of [
      REVIEW.sourceTicket,
      REVIEW.layer,
      REVIEW.stores,
      REVIEW.languages,
      REVIEW.channel,
      REVIEW.owner,
      REVIEW.validUntil,
      REVIEW.returnReason,
      REVIEW.return,
      REVIEW.approve,
      REVIEW.approveEdited,
      REVIEW.edited,
      REVIEW.aiPrefilled,
      REVIEW.current,
      REVIEW.proposed,
    ]) {
      expectText(ADMIN, text);
    }
    expectText(ADMIN, REVIEW.suggestionNote);
    expect(ADMIN.includes(REVIEW.note)).toBe(true);
  });

  it('K13 知识缺口：说明、超限表头、簇行、原因与草稿块', () => {
    expectText(
      ADMIN,
      GAPS.intro({ gaps: 5, clusters: 3, newClusters: 3, drafted: 3, at: '09-07 09:30' }),
    );
    expectText(ADMIN, GAPS.overLimit('09-14 09:30', 12, 10));
    expectText(ADMIN, GAPS.count(2));
    expectText(ADMIN, GAPS.where('MX', 'es'));
    expectText(ADMIN, GAPS.pending('policy'));
    expectText(ADMIN, GAPS.pending('faq'));
    expectText(ADMIN, GAPS.latest('09-12'));
    for (const text of [GAPS.link, GAPS.dismiss, GAPS.redraft, GAPS.draft]) {
      expect(ADMIN.includes(text), text).toBe(true);
    }
    for (const reason of [
      gapReasonLabels.knowledge_gap,
      gapReasonLabels.low_confidence,
      gapReasonLabels.edited_facts,
      gapReasonLabels.rejected_knowledge_error,
    ]) {
      expectText(ADMIN, reason);
    }
    expect(ADMIN.includes(GAPS.drafted(true))).toBe(true);
    expectText(ADMIN, GAPS.draftBasis('09-07 09:30', '2 条缺口来信与「FBM 补发标准」'));
    expectText(ADMIN, GAPS.draftScope('policy', 'Forcome Direct（MX）', '西语'));
  });

  it('全部意图的写法', () => {
    expect(AI.includes(ALL_INTENTS_LABEL)).toBe(true);
  });
});
