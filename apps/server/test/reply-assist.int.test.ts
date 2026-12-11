import {
  assetPickerSchema,
  channelContentSettingsSchema,
  channelSettingsSchema,
  linkMessages,
  replyCheckResultSchema,
  replyComposerSchema,
  replyLinkRulesSchema,
  replyMessages,
  replySendResultSchema,
  replyTranslationSchema,
  templateSchema,
  ticketTemplatesSchema,
  type ReplyCheckResult,
  type ReplyContent,
  type ReplyLink,
  type TemplateInput,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { readDemoAssetImage } from '@forcome/fixtures/assets';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import PostalMime from 'postal-mime';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SENT_CHECK_AFTER, sendOutboundJob } from '../src/modules/channel';
import {
  gmailClient,
  modelClient,
  type FakeGmail,
  type FakeModels,
} from '../src/modules/integration';
import { modelBreaker, modelCall } from '../src/modules/integration/schema';
import type { ApiClient } from './api-client';
import { startTestHarness, type TestHarness } from './harness';

/*
 * 回复辅助（合并期待办 12；PRD R-LG-03、R-ST-04、7.10 R-CC、E-22，AC-AI-06、07、09；原型 K14、K16、K24、I13、I32）：
 * - 素材库（knowledge.asset）的图与 K14 选择器的接口、插入链接用的白名单；
 * - 带插入图片与链接的回复：检查（亚马逊不支持图片和链接、邮件链接只在白名单、图片只来自素材库）、凭证绑定插入、发信组装
 *   （正文 → 图片 → 链接 → 签名，图片 CID 内联）；
 * - 用中文写：两次 translate 调用出译文与回译，坐席确认后把译文当正文检查、发出；没生成出来 503；
 * - 模板（K24）与按工单取模板的三层取值（店铺 > 平台 > 全局）、K16 链接白名单的读写与店铺覆盖、P18 签名与「覆盖项」；
 * - 与发信状态（待办 11）的组合：「重新发送」照原样带回复内容与内联图片，回复框保留的草稿是坐席写的正文（不含图片、链接与签名）。
 * 模型一律是 Fake。
 */

const fixture = getDemoFixture();
const storeNamed = (name: string) => fixture.stores.find((s) => s.name === name)!;
/** 亚马逊（Gmail） */
const DIRECT = storeNamed('Forcome Direct');
/** Shopify（Gmail） */
const COM = storeNamed('forcome.com');
/** Shopify（Gmail），墨西哥站 */
const MX = storeNamed('forcome.mx');
const LI_TING = fixture.members.find((m) => m.name === '李婷')!;
const assetCoded = (code: string) => fixture.assets.find((a) => a.code === code)!;
/** 拆下并清洗 HEPA 滤芯（吸力下降） */
const FILTER = assetCoded('IMG-V2-014');
/** 检查车充保险丝（车充不通电） */
const FUSE = assetCoded('IMG-V2-009');
const GUIDE: ReplyLink = {
  url: 'https://forcome.com/support/v2-filter',
  text: 'V2 filter care guide',
};

const NOW = '2026-09-11T10:00:00+08:00';

let t: TestHarness;
let gmail: FakeGmail;
let models: FakeModels;
/** 坐席 */
let liting: ApiClient;
let chenchen: ApiClient;
/** 客服主管：K16、K24 */
let zhoumin: ApiClient;
/** 管理员：P18 */
let liuyang: ApiClient;
let seq = 0;

const slug = (name: string) => name.toLowerCase().replace(/\W+/g, '.');

/** 一封客户来信归并成工单，返回工单号 */
async function letter(
  store: { mailbox: string; platform: string },
  customer: string,
  text: string,
): Promise<string> {
  seq += 1;
  const amazon = store.platform === '亚马逊';
  const messageId = `<${slug(customer)}-${seq}@customer.example>`;
  gmail.deliver({
    to: store.mailbox,
    from: {
      name: customer,
      address: amazon
        ? `${slug(customer)}@marketplace.amazon.com`
        : `${slug(customer)}@customer.example`,
    },
    subject: 'About my vacuum',
    text,
    at: t.clock.now(),
    messageId,
  });
  await t.runJobs();
  const { rows } = await t.runtime.db.execute<{ number: string }>(sql`
    SELECT k.number FROM channel.message m
      JOIN ticket.ticket_message tm ON tm.channel_message_id = m.id
      JOIN ticket.ticket k ON k.id = tm.ticket_id
     WHERE m.rfc_message_id = ${messageId} AND m.direction = 'inbound'`);
  expect(rows).toHaveLength(1);
  return rows[0]!.number;
}

/** 来信的译文按来信的语言给原文语言；中文回复的译文与回译给定；回复检查的模型项都通过 */
function answers(overrides: { translation?: string; backTranslation?: string } = {}) {
  models.respondWith((request) => {
    const user = request.messages[1]?.content ?? '';
    switch (request.tool?.name) {
      case 'submit_translation':
        return {
          output: {
            sourceLanguage: /\b(hola|aspiradora)\b/i.test(user) ? 'es' : 'en',
            translation: '（译文）',
          },
        };
      case 'submit_reply_check':
        return {
          output: {
            items: [
              { code: 'policy', verdict: 'pass', findings: [] },
              { code: 'facts', verdict: 'pass', findings: [] },
            ],
          },
        };
      case 'submit_reply_translation':
        return {
          output: {
            translation:
              overrides.translation ??
              'Hola Ana, lamentamos el problema. Por favor, limpie el filtro y pruebe de nuevo.',
          },
        };
      case 'submit_back_translation':
        return {
          output: {
            backTranslation:
              overrides.backTranslation ?? '您好 Ana，很抱歉出了问题。请清洗滤芯后再试一次。',
          },
        };
      default:
        return undefined;
    }
  });
}

async function check(client: ApiClient, number: string, content: Partial<ReplyContent>) {
  const res = await client.post(`/api/ai/tickets/${number}/reply-check`, content);
  expect(res.status, await res.clone().text()).toBe(200);
  return replyCheckResultSchema.parse(await res.json());
}

const channelItem = (result: ReplyCheckResult) => result.items.find((i) => i.item === 'channel')!;

async function send(
  client: ApiClient,
  number: string,
  content: ReplyContent,
  result: ReplyCheckResult,
) {
  const res = await client.post(`/api/ai/tickets/${number}/replies`, {
    requestId: randomUUID(),
    memberId: LI_TING.id,
    ...content,
    checkToken: result.token,
    acknowledged: [],
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function outboundOf(id: string) {
  const { rows } = await t.runtime.db.execute<{
    text_body: string;
    html_body: string | null;
    content: ReplyContent | null;
    inline_images: { cid: string; filename: string; contentType: string }[] | null;
  }>(
    sql`SELECT text_body, html_body, content, inline_images FROM channel.outbound WHERE id = ${id}`,
  );
  return rows[0]!;
}

async function ticketTemplates(client: ApiClient, number: string) {
  const res = await client.get(`/api/inbox/tickets/${number}/templates`);
  expect(res.status).toBe(200);
  return ticketTemplatesSchema.parse(await res.json()).templates;
}

async function linkDomains(client: ApiClient, number: string) {
  const res = await client.get(`/api/inbox/tickets/${number}/link-rules`);
  expect(res.status).toBe(200);
  return replyLinkRulesSchema.parse(await res.json()).domains;
}

beforeAll(async () => {
  t = await startTestHarness({ now: NOW });
  await t.loadFixtures();
  await t.useGmailForFixtureMailboxes();
  gmail = t.clients.fake(gmailClient);
  models = t.clients.fake(modelClient);
  await t.runJobs();
  liting = await t.loginAs({ member: 'liting' });
  chenchen = await t.loginAs({ member: 'chenchen' });
  zhoumin = await t.loginAs({ member: 'zhoumin' });
  liuyang = await t.loginAs({ member: 'liuyang' });
});

afterAll(async () => {
  await t.close();
});

beforeEach(async () => {
  models.reset();
  await t.runtime.db.delete(modelBreaker);
  answers();
});

describe('素材库与 K14 选择器', () => {
  it('示例数据的图片素材都在；按本工单推荐的排前（来信匹配排查主题），带推荐依据；图按内容返回', async () => {
    const number = await letter(COM, 'Olivia Suction', 'Hi, my V2 lost suction after a month.');
    const res = await liting.get(`/api/inbox/tickets/${number}/assets`);
    expect(res.status).toBe(200);
    const picker = assetPickerSchema.parse(await res.json());
    expect(picker.assets.map((a) => a.code).sort()).toEqual(
      fixture.assets.map((a) => a.code).sort(),
    );
    // 吸力下降的三张推荐，车充那张不推荐
    expect(picker.recommendedIds).toHaveLength(3);
    expect(picker.recommendedIds).toContain(FILTER.id);
    expect(picker.recommendedIds).not.toContain(FUSE.id);
    expect(
      picker.assets
        .slice(0, 3)
        .map((a) => a.id)
        .sort(),
    ).toEqual([...picker.recommendedIds].sort());
    expect(picker.basis).toEqual(['吸力下降']);

    const card = picker.assets.find((a) => a.id === FILTER.id)!;
    expect(card).toMatchObject({
      kind: 'image',
      title: FILTER.title,
      topic: '吸力下降',
      url: null,
    });
    const image = await liting.get(card.imageUrl!);
    expect(image.status).toBe(200);
    expect(image.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await image.arrayBuffer())).toEqual(
      Buffer.from(readDemoAssetImage(FILTER.steps[0]!.image)),
    );
  });

  it('插入链接用的白名单：邮件工单为对店铺生效的域名，亚马逊工单为空', async () => {
    const email = await letter(COM, 'Liam Links', 'Hello, where can I find the manual?');
    expect(await linkDomains(liting, email)).toEqual(
      fixture.linkWhitelist.map((entry) => entry.domain),
    );
    const amazon = await letter(DIRECT, 'Amy Amazon', 'Hello, where can I find the manual?');
    expect(await linkDomains(liting, amazon)).toEqual([]);
  });
});

describe('插入的图片与链接（E-22、AC-AI-06、AC-AI-07）', () => {
  it('亚马逊工单：插入了图片或链接，渠道内容能力不通过，发送被拒', async () => {
    const number = await letter(DIRECT, 'Ben Amazon', 'Hello, my vacuum lost suction.');
    const content = {
      body: 'Hi Ben, sorry about that. Please clean the filter and try again.',
      assetIds: [FILTER.id],
      links: [GUIDE],
    };
    const result = await check(liting, number, content);
    expect(channelItem(result)).toEqual({
      item: 'channel',
      status: 'failed',
      findings: [
        { excerpt: `[图：${FILTER.title}]`, reason: linkMessages.amazonUnsupported },
        { excerpt: 'forcome.com/support/v2-filter', reason: linkMessages.amazonUnsupported },
      ],
    });
    const sent = await send(liting, number, content, result);
    expect(sent).toEqual({
      status: 400,
      body: { error: 'check_failed', message: replyMessages.ruleFailed },
    });
  });

  it('邮件工单：链接不在白名单（插入的或正文里写的）报「链接不在白名单」，不能发', async () => {
    const number = await letter(COM, 'Cara Links', 'Hello, my vacuum lost suction.');
    const inserted = await check(liting, number, {
      body: 'Hi Cara, please see the guide below.',
      links: [{ url: 'https://bit.ly/3xYz', text: 'guide' }],
    });
    expect(channelItem(inserted)).toMatchObject({
      status: 'failed',
      findings: [{ excerpt: 'bit.ly/3xYz', reason: linkMessages.notWhitelisted('bit.ly') }],
    });
    const written = await check(liting, number, {
      body: 'Hi Cara, the guide is at https://bit.ly/3xYz for you.',
    });
    expect(channelItem(written)).toMatchObject({
      status: 'failed',
      findings: [
        {
          excerpt: 'Hi Cara, the guide is at https://bit.ly/3xYz for you.',
          reason: '链接不在白名单：bit.ly。请从素材库选择或联系客服主管加白',
        },
      ],
    });
  });

  it('图片不在素材库（查不到的素材）不通过', async () => {
    const number = await letter(COM, 'Dan Images', 'Hello, my vacuum lost suction.');
    const result = await check(liting, number, {
      body: 'Hi Dan, please see the picture below.',
      assetIds: [randomUUID()],
    });
    expect(channelItem(result)).toMatchObject({
      status: 'failed',
      findings: [{ excerpt: '插入的图片', reason: linkMessages.notInLibrary }],
    });
  });

  it('素材库的图与白名单链接：检查通过；凭证绑定插入（换了图请重新检查）；发出时 正文 → 图片 → 链接 → 签名，图片 CID 内联', async () => {
    const number = await letter(COM, 'Eva Inline', 'Hi, my V2 lost suction.');
    const content: ReplyContent = {
      body: 'Hi Eva,\n\nTry this first:\n1. Twist the dust cup off.',
      assetIds: [FILTER.id],
      links: [GUIDE],
    };
    const result = await check(liting, number, content);
    expect(channelItem(result)).toEqual({ item: 'channel', status: 'passed', findings: [] });

    const swapped = await send(liting, number, { ...content, assetIds: [FUSE.id] }, result);
    expect(swapped).toEqual({
      status: 400,
      body: { error: 'recheck', message: replyMessages.recheck },
    });

    const sentBefore = gmail.sentMessages.length;
    const sent = await send(liting, number, content, result);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const { outboundId } = replySendResultSchema.parse(sent.body);
    const row = await outboundOf(outboundId);
    // 素材的每一步都带上、按先后（待办 20，协调者 2026-12-11 定）：英文回复在图下写那一步的文字
    expect(FILTER.steps).toHaveLength(4);
    expect(row.text_body).toBe(
      `Hi Eva,\n\nTry this first:\n1. Twist the dust cup off.\n\n[图：${FILTER.title}]\n` +
        FILTER.steps.map((step, i) => `${i + 1}. ${step.text}`).join('\n') +
        `\n\nV2 filter care guide: ${GUIDE.url}\n\n${COM.signature}`,
    );
    expect(row.content).toEqual(content);
    expect(row.inline_images).toEqual(
      FILTER.steps.map((_, i) => ({
        cid: expect.stringMatching(
          new RegExp(`^img-v2-014\\.${i + 1}\\.[0-9a-f]{12}@forcome-support$`),
        ) as string,
        filename: `IMG-V2-014-${i + 1}.png`,
        contentType: 'image/png',
        contentHash: expect.any(String) as string,
      })),
    );
    const cids = row.inline_images!.map((image) => image.cid);
    const positions = cids.map((cid) => row.html_body!.indexOf(`<img src="cid:${cid}"`));
    expect(positions.every((at, i) => at > (positions[i - 1] ?? -1))).toBe(true);
    expect(row.html_body).toContain(`<a href="${GUIDE.url}">V2 filter care guide</a>`);

    await t.runJobs();
    expect(gmail.sentMessages).toHaveLength(sentBefore + 1);
    const mail = await PostalMime.parse(gmail.sentMessages.at(-1)!.raw);
    expect(mail.text?.trim()).toBe(row.text_body);
    expect(mail.attachments.map((file) => [file.filename, file.contentId])).toEqual(
      cids.map((cid, i) => [`IMG-V2-014-${i + 1}.png`, `<${cid}>`]),
    );
    for (const [i, file] of mail.attachments.entries()) {
      expect(mail.html).toContain(`cid:${cids[i]}`);
      expect(file).toMatchObject({ mimeType: 'image/png', disposition: 'inline' });
      expect(Buffer.from(file.content as ArrayBuffer)).toEqual(
        Buffer.from(readDemoAssetImage(FILTER.steps[i]!.image)),
      );
    }
  });

  it('西班牙语回复：4 步的图按顺序都在，可见正文里没有英文步骤（写在图片的替代文本里）', async () => {
    const number = await letter(MX, 'Elena Ruiz', 'Hola, mi aspiradora perdió succión.');
    const content: ReplyContent = {
      body: 'Hola Elena, lamentamos el problema. Por favor, limpie el filtro como se muestra en las imágenes.',
      assetIds: [FILTER.id],
      links: [],
    };
    const result = await check(liting, number, content);
    const sent = await send(liting, number, content, result);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const row = await outboundOf(replySendResultSchema.parse(sent.body).outboundId);
    await t.runJobs();
    const mail = await PostalMime.parse(gmail.sentMessages.at(-1)!.raw);
    expect(mail.attachments).toHaveLength(4);
    expect(row.inline_images).toHaveLength(4);
    const visible = mail.html!.replace(/<[^>]*>/g, ' ');
    for (const step of FILTER.steps) {
      expect(visible).not.toContain(step.text);
      expect(mail.text).not.toContain(step.text);
      expect(mail.html).toContain(`alt="${step.text}"`);
    }
  });

  it('图片合计超过一封信的上限：检查就报（插入时），发不出去', async () => {
    const number = await letter(COM, 'Hugo Heavy', 'Hello, my vacuum lost suction.');
    const heavy = randomUUID();
    await t.runtime.db.execute(sql`
      INSERT INTO knowledge.asset (id, code, kind, title, steps, created_at, updated_at)
      VALUES (${heavy}, 'IMG-HEAVY', 'image', '很大的图', ${JSON.stringify(
        Array.from({ length: 4 }, (_, i) => ({
          contentHash: String(i).repeat(64),
          contentType: 'image/png',
          size: 4 * 1024 * 1024,
          fileName: `step${i + 1}.png`,
          text: `Step ${i + 1}`,
        })),
      )}::jsonb, now(), now())`);
    const content = { body: 'Hi Hugo, please see the pictures below.', assetIds: [heavy] };
    const result = await check(liting, number, content);
    expect(channelItem(result)).toMatchObject({
      status: 'failed',
      findings: [{ excerpt: '插入的图片', reason: linkMessages.imagesTooLarge }],
    });
    await t.runtime.db.execute(sql`DELETE FROM knowledge.asset WHERE id = ${heavy}`);
  });
});

describe('与发信状态的组合（待办 11 的 I5）', () => {
  it('带插入的回复结果不明：回复框保留的草稿是坐席写的正文（不含图片、链接与签名）；「重新发送」照原样带回复内容与内联图片', async () => {
    const number = await letter(COM, 'Rex Resend', 'Hi, my V2 lost suction.');
    const content: ReplyContent = {
      body: 'Hi Rex,\n\nPlease rinse the filter first.',
      assetIds: [FILTER.id],
      links: [GUIDE],
    };
    const result = await check(liting, number, content);
    gmail.faults.failNext({ kind: 'timeout' }, { operation: 'users.messages.send' });
    const sent = await send(liting, number, content, result);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const { outboundId } = replySendResultSchema.parse(sent.body);
    await t.runJobs({ allowFailures: true });
    t.clock.advance(SENT_CHECK_AFTER);
    await t.enqueue(sendOutboundJob, { outboundId });
    await t.runJobs({ allowFailures: true });

    const composer = replyComposerSchema.parse(
      await (await liting.get(`/api/inbox/tickets/${number}/reply`)).json(),
    );
    expect(composer.lastOutbound).toMatchObject({
      id: outboundId,
      status: 'unknown',
      body: content.body,
    });
    const original = await outboundOf(outboundId);
    expect(original.text_body).toContain(COM.signature);

    const sentBefore = gmail.sentMessages.length;
    const resend = await liting.post(`/api/ai/tickets/${number}/outbounds/${outboundId}/resend`, {
      requestId: randomUUID(),
      memberId: LI_TING.id,
      confirmedResend: true,
    });
    expect(resend.status, await resend.clone().text()).toBe(200);
    const fresh = replySendResultSchema.parse(await resend.json()).outboundId;
    const copy = await outboundOf(fresh);
    expect(copy).toEqual(original);
    await t.runJobs();
    expect(gmail.sentMessages).toHaveLength(sentBefore + 1);
    const mail = await PostalMime.parse(gmail.sentMessages.at(-1)!.raw);
    expect(mail.attachments).toHaveLength(FILTER.steps.length);
    expect(mail.attachments[0]).toMatchObject({
      filename: 'IMG-V2-014-1.png',
      disposition: 'inline',
      contentId: `<${original.inline_images![0]!.cid}>`,
    });
  });
});

describe('用中文写（R-LG-03、AC-AI-09）', () => {
  it('中文稿 → 西班牙语译文与中文回译（两次 translate，界面一档、关思考；回译只看译文）；确认后译文照手写回复检查、发出', async () => {
    const number = await letter(MX, 'Ana Lopez', 'Hola, mi aspiradora perdió succión.');
    const composer = replyComposerSchema.parse(
      await (await liting.get(`/api/inbox/tickets/${number}/reply`)).json(),
    );
    // 回复语言默认等于来信语言（R-LG-02）
    expect(composer.replyLanguage).toBe('es');

    const callsBefore = models.calls.length;
    const chinese = 'Ana 您好，很抱歉出了问题。请清洗滤芯后再试一次。';
    const res = await liting.post(`/api/ai/tickets/${number}/reply-translation`, {
      chinese,
      language: 'es',
    });
    expect(res.status, await res.clone().text()).toBe(200);
    const translated = replyTranslationSchema.parse(await res.json());
    expect(translated).toEqual({
      language: 'es',
      translation:
        'Hola Ana, lamentamos el problema. Por favor, limpie el filtro y pruebe de nuevo.',
      backTranslation: '您好 Ana，很抱歉出了问题。请清洗滤芯后再试一次。',
      generatedAt: t.clock.now().toISOString(),
    });
    const [forward, back] = models.calls.slice(callsBefore);
    expect(forward!.tool?.name).toBe('submit_reply_translation');
    expect(forward!.messages[0]!.content).toContain('翻成西班牙语');
    expect(forward!.messages[1]!.content).toContain(chinese);
    expect(back!.tool?.name).toBe('submit_back_translation');
    expect(back!.messages[1]!.content).toContain(translated.translation);
    expect(back!.messages[1]!.content).not.toContain(chinese);
    const calls = await t.runtime.db
      .select({ use: modelCall.use, tier: modelCall.tier, thinking: modelCall.thinking })
      .from(modelCall)
      .where(sql`${modelCall.ticketId} = (SELECT id FROM ticket.ticket WHERE number = ${number})`);
    expect(calls.filter((c) => c.use === 'translate' && c.tier === 'interactive')).toEqual([
      { use: 'translate', tier: 'interactive', thinking: 'off' },
      { use: 'translate', tier: 'interactive', thinking: 'off' },
    ]);

    // 生成是用户操作：坐席持着编辑锁，别人来生成 409
    const other = await chenchen.post(`/api/ai/tickets/${number}/reply-translation`, {
      chinese,
      language: 'es',
    });
    expect(other.status).toBe(409);

    // 坐席确认：发出的是译文（检查也看译文）
    const content = { body: translated.translation, assetIds: [], links: [] };
    const result = await check(liting, number, content);
    expect(result.items.every((i) => i.status === 'passed')).toBe(true);
    const sent = await send(liting, number, content, result);
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    const { outboundId } = replySendResultSchema.parse(sent.body);
    expect((await outboundOf(outboundId)).text_body).toBe(
      `${translated.translation}\n\n${MX.signature}`,
    );
  });

  it('没生成出来（主备都不可用）：503「AI 暂时没有生成出来」，不改工单', async () => {
    const number = await letter(COM, 'Fay Fail', 'Hello, my vacuum lost suction.');
    models.respondWith((request) =>
      request.tool?.name === 'submit_reply_translation'
        ? { error: 'server_error', status: 503 }
        : undefined,
    );
    const res = await liting.post(`/api/ai/tickets/${number}/reply-translation`, {
      chinese: '您好，请清洗滤芯。',
      language: 'en',
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({
      error: 'translation_unavailable',
      message: 'AI 暂时没有生成出来',
    });
  });

  it('中文稿为空或超过 1000 字：400', async () => {
    const number = await letter(COM, 'Gus Long', 'Hello, my vacuum lost suction.');
    for (const chinese of ['  ', '好'.repeat(1001)]) {
      const res = await liting.post(`/api/ai/tickets/${number}/reply-translation`, {
        chinese,
        language: 'en',
      });
      expect(res.status).toBe(400);
    }
  });
});

describe('模板（K24）与按工单取模板（R-ST-04 三层取值）', () => {
  const notice = (name: string, scope: TemplateInput['scope']): TemplateInput => ({
    name,
    purpose: 'notice',
    language: 'en',
    scope,
    body: `Hi {客户名}, this is the ${name} notice from {店铺名} about order {订单号}.`,
  });

  async function create(input: TemplateInput) {
    const res = await zhoumin.post('/api/settings/templates', input);
    expect(res.status, await res.clone().text()).toBe(201);
    return templateSchema.parse(await res.json());
  }

  it('全局、平台、店铺各一个：每张工单取盖得住它店铺的最近一层，变量已代入', async () => {
    t.clock.set('2026-09-11T11:00:00+08:00');
    await create(notice('global', { platform: null, storeIds: [] }));
    await create(notice('shopify', { platform: 'shopify', storeIds: [] }));
    await create(notice('com', { platform: null, storeIds: [COM.id] }));

    const pick = async (store: typeof COM, customer: string) =>
      (await ticketTemplates(liting, await letter(store, customer, 'Hello there, any update?')))
        .filter((tpl) => tpl.purpose === 'notice' && tpl.language === 'en')
        .map((tpl) => tpl.name);
    expect(await pick(COM, 'Hana Com')).toEqual(['com']);
    expect(await pick(MX, 'Ivan Mx')).toEqual(['shopify']);
    expect(await pick(DIRECT, 'Jade Direct')).toEqual(['global']);

    const number = await letter(COM, 'Kai Vars', 'Hello there, any update?');
    const [filled] = (await ticketTemplates(liting, number)).filter((tpl) => tpl.name === 'com');
    expect(filled!.body).toBe(
      'Hi Kai Vars, this is the com notice from forcome.com about order {订单号}.',
    );
  });

  it('示例数据的西班牙语进展回复只适用 Forcome Direct 与 forcome.mx：forcome.com 的工单取不到', async () => {
    const es = (templates: { purpose: string; language: string; name: string }[]) =>
      templates
        .filter((tpl) => tpl.purpose === 'progress' && tpl.language === 'es')
        .map((tpl) => tpl.name);
    expect(
      es(await ticketTemplates(liting, await letter(MX, 'Luz Mx', 'Hola, ¿novedades?'))),
    ).toEqual(['进展回复 · 西班牙语']);
    expect(
      es(await ticketTemplates(liting, await letter(COM, 'Max Com', 'Hello, any news?'))),
    ).toEqual([]);
  });

  it('保存时检查：进展回复不得含具体时刻；坐席没有这项设置；编辑带版本号，冲突 409；记审计', async () => {
    const progress: TemplateInput = {
      name: '进展回复 · 承运商',
      purpose: 'progress',
      language: 'en',
      scope: { platform: null, storeIds: [] },
      body: 'Hi {客户名}, we are checking order {订单号} with the carrier and will update you by Friday.',
    };
    const refused = await zhoumin.post('/api/settings/templates', progress);
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { fields: unknown }).fields).toEqual({
      body: '进展回复不得含具体时刻：「by Friday」',
    });
    expect((await liting.post('/api/settings/templates', progress)).status).toBe(403);

    const created = await create({
      ...progress,
      body: 'Hi {客户名}, we are checking order {订单号} with the carrier and will update you soon.',
    });
    const update = { ...progress, body: 'Hi {客户名}, we are still checking.', version: 1 };
    expect((await zhoumin.put(`/api/settings/templates/${created.id}`, update)).status).toBe(200);
    expect((await zhoumin.put(`/api/settings/templates/${created.id}`, update)).status).toBe(409);
    const [audit] = await t.auditRecords({ action: 'setting.template_update' });
    expect(audit).toMatchObject({
      objectLabel: '模板 · 进展回复 · 承运商',
      after: { body: 'Hi {客户名}, we are still checking.', storeIds: [] },
    });
  });
});

describe('K16 链接白名单', () => {
  async function save(client: ApiClient, changes: unknown) {
    return client.put('/api/settings/channel-content', changes);
  }

  it('客服主管读写；只填域名、不重复；限定店铺的只对那个店铺生效；记审计', async () => {
    expect((await liting.get('/api/settings/channel-content')).status).toBe(403);
    const before = channelContentSettingsSchema.parse(
      await (await zhoumin.get('/api/settings/channel-content')).json(),
    );
    expect(before.whitelist).toEqual(
      fixture.linkWhitelist.map((entry) => ({ domain: entry.domain, storeIds: [] })),
    );

    const wrong = await save(zhoumin, {
      add: [
        { domain: 'https://manuals.example.com/v2', storeIds: [] },
        { domain: 'Forcome.com', storeIds: [] },
      ],
      remove: [],
    });
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { fields: unknown }).fields).toEqual({
      'add.0': '请只填域名，例如 forcome.com',
      'add.1': 'forcome.com 已在白名单里',
    });

    const saved = await save(zhoumin, {
      add: [{ domain: 'Manuals.Example.com', storeIds: [COM.id] }],
      remove: [],
    });
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(channelContentSettingsSchema.parse(await saved.json()).whitelist.at(-1)).toEqual({
      domain: 'manuals.example.com',
      storeIds: [COM.id],
    });
    expect(await linkDomains(liting, await letter(COM, 'Nia Com', 'Hello, manual?'))).toContain(
      'manuals.example.com',
    );
    expect(await linkDomains(liting, await letter(MX, 'Oto Mx', 'Hola, ¿manual?'))).not.toContain(
      'manuals.example.com',
    );
    const [audit] = await t.auditRecords({ action: 'setting.link_whitelist' });
    expect(audit).toMatchObject({
      objectLabel: '处理规则 · 链接白名单',
      after: {
        domains: [
          ...fixture.linkWhitelist.map((e) => e.domain),
          'manuals.example.com（forcome.com）',
        ],
      },
    });
  });

  it('P18 店铺表：签名（只在店铺抽屉维护）与「覆盖项」（模板 N、白名单 N）', async () => {
    const settings = channelSettingsSchema.parse(
      await (await liuyang.get('/api/channel/settings')).json(),
    );
    const com = settings.stores.find((s) => s.id === COM.id)!;
    expect(com.signature).toBe(COM.signature);
    // 上面建的 com 模板与 manuals.example.com 都限定到 forcome.com；示例数据的西班牙语进展回复限定到 Forcome Direct 与 forcome.mx
    expect(com.overrides).toEqual([
      { kind: 'template', count: 1 },
      { kind: 'whitelist', count: 1 },
    ]);
    expect(settings.stores.find((s) => s.id === MX.id)!.overrides).toEqual([
      { kind: 'template', count: 1 },
    ]);
  });

  it('删掉限定店铺的域名，覆盖随之没了', async () => {
    const res = await save(zhoumin, { add: [], remove: ['manuals.example.com'] });
    expect(res.status).toBe(200);
    expect(
      channelContentSettingsSchema.parse(await res.json()).whitelist.map((e) => e.domain),
    ).toEqual(fixture.linkWhitelist.map((e) => e.domain));
  });
});
