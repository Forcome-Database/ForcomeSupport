import {
  templatePurposes,
  replyLanguages,
  type ConfigScope,
  type Template,
  type TemplateInput,
  type TemplateUpdate,
  type TicketTemplate,
} from '@forcome/contracts';
import { asc, eq } from 'drizzle-orm';
import {
  defineFixtureStep,
  FieldValidationError,
  OptimisticLockError,
  pickNearest,
  recordAudit,
  updateWithVersion,
  type Actor,
  type DbExecutor,
  type ScopedStore,
  type Tx,
} from '../core';
import { whitelistDomainsForAll } from '../knowledge';
import { template } from './schema';
import { fillTemplate, templateInputErrors } from './template-rules';

/*
 * 模板（K24，规格 3.6 `ticket.template`；合并期待办 12）：
 * - 设置页：列表（按建立先后）、新建与编辑（抽屉内保存，乐观锁，保存时检查 template-rules.ts，记审计「新建模板」「编辑模板」）；
 *   适用店铺里的店铺是否存在由接口先核对（店铺在 channel）；
 * - 按工单取模板（templatesForTicket）：每种用途 × 语言在盖得住工单店铺的模板里按 店铺 > 平台 > 全局 取一个（R-ST-04），代入变量。
 *   回复框不加模板入口（协调者 2026-12-06 定）：第 22、24 张起草进展回复时取它；
 * - templateOverrideCounts：P18「覆盖项」的「模板 N」（适用店铺含这个店铺的模板数）。
 * 「进展回复」已放开自动发送时改进展回复模板会暂停它（R-SD-06），随第 47 张的自动发送接上（ticket.progress_template_changed）。
 */

type TemplateRow = typeof template.$inferSelect;

function scopeOf(row: Pick<TemplateRow, 'platform' | 'storeIds'>): ConfigScope {
  return { platform: row.platform, storeIds: [...row.storeIds] };
}

function toTemplate(row: TemplateRow): Template {
  return {
    id: row.id,
    name: row.name,
    purpose: row.purpose,
    language: row.language,
    scope: scopeOf(row),
    body: row.body,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedByName,
  };
}

/** 设置页的模板列表（按建立先后） */
export async function listTemplates(db: DbExecutor): Promise<Template[]> {
  const rows = await db.select().from(template).orderBy(asc(template.createdAt), asc(template.id));
  return rows.map(toTemplate);
}

/** 规范化：名称与正文去掉首尾空白、换行统一成 \n，适用店铺去重 */
function normalized(input: TemplateInput): TemplateInput {
  return {
    ...input,
    name: input.name.trim(),
    body: input.body.replace(/\r\n?/g, '\n').trim(),
    scope: { platform: input.scope.platform, storeIds: [...new Set(input.scope.storeIds)] },
  };
}

function auditSnapshot(input: TemplateInput) {
  return {
    name: input.name,
    purpose: input.purpose,
    language: input.language,
    platform: input.scope.platform,
    storeIds: [...input.scope.storeIds],
    body: input.body,
  };
}

async function assertValid(tx: Tx, input: TemplateInput): Promise<void> {
  const domains = await whitelistDomainsForAll(tx.db, input.scope.storeIds);
  const errors = templateInputErrors(input, domains);
  if (Object.keys(errors).length > 0) throw new FieldValidationError(errors);
}

const actorName = (actor: Actor) => (actor.kind === 'member' ? actor.name : null);

/** 新建模板（抽屉「保存」）：填错抛 FieldValidationError，不写数据 */
export async function createTemplate(tx: Tx, actor: Actor, raw: TemplateInput): Promise<Template> {
  const input = normalized(raw);
  await assertValid(tx, input);
  const [row] = await tx.db
    .insert(template)
    .values({
      name: input.name,
      purpose: input.purpose,
      language: input.language,
      platform: input.scope.platform,
      storeIds: input.scope.storeIds,
      body: input.body,
      createdAt: tx.now,
      updatedAt: tx.now,
      updatedByName: actorName(actor),
    })
    .returning();
  await recordAudit(tx, actor, {
    action: 'setting.template_create',
    objectType: 'setting',
    objectId: row!.id,
    objectLabel: `模板 · ${row!.name}`,
    after: auditSnapshot(input),
  });
  return toTemplate(row!);
}

/** 编辑模板：没有为 null；版本对不上 409（G7）；填错抛 FieldValidationError */
export async function updateTemplate(
  tx: Tx,
  actor: Actor,
  id: string,
  raw: TemplateUpdate,
): Promise<Template | null> {
  const { version, ...rest } = raw;
  const input = normalized(rest);
  const [current] = await tx.db.select().from(template).where(eq(template.id, id)).limit(1);
  if (!current) return null;
  if (current.version !== version) throw new OptimisticLockError('ticket.template', id);
  await assertValid(tx, input);
  const row = await updateWithVersion(
    tx,
    template,
    { id, version },
    {
      name: input.name,
      purpose: input.purpose,
      language: input.language,
      platform: input.scope.platform,
      storeIds: input.scope.storeIds,
      body: input.body,
      updatedAt: tx.now,
      updatedByName: actorName(actor),
    },
  );
  await recordAudit(tx, actor, {
    action: 'setting.template_update',
    objectType: 'setting',
    objectId: id,
    objectLabel: `模板 · ${row.name}`,
    before: auditSnapshot({
      name: current.name,
      purpose: current.purpose,
      language: current.language,
      scope: scopeOf(current),
      body: current.body,
    }),
    after: auditSnapshot(input),
  });
  return toTemplate(row);
}

/** 按工单取模板（见文件头）：用途 × 语言各取一个，按用途、语言的先后 */
export async function templatesForTicket(
  db: DbExecutor,
  store: ScopedStore,
  values: {
    readonly customerName: string;
    readonly orderNumber: string | null;
    readonly storeName: string;
  },
): Promise<TicketTemplate[]> {
  const rows = await db.select().from(template);
  const items = rows.map((row) => ({ row, scope: scopeOf(row), updatedAt: row.updatedAt }));
  const picked: TicketTemplate[] = [];
  for (const purpose of templatePurposes) {
    for (const language of replyLanguages) {
      const best = pickNearest(
        items.filter((item) => item.row.purpose === purpose && item.row.language === language),
        store,
      );
      if (!best) continue;
      picked.push({
        id: best.row.id,
        name: best.row.name,
        purpose,
        language,
        body: fillTemplate(best.row.body, values),
      });
    }
  }
  return picked;
}

/** P18「覆盖项」的「模板 N」：适用店铺含各店铺的模板数 */
export async function templateOverrideCounts(db: DbExecutor): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const row of await db.select({ storeIds: template.storeIds }).from(template)) {
    for (const storeId of row.storeIds) counts.set(storeId, (counts.get(storeId) ?? 0) + 1);
  }
  return counts;
}

/** 示例数据的模板（data.py 的 TEMPLATES 与 TEMPLATE_BODIES）：按确定性 id 写入，已有的跳过 */
export const ticketTemplatesFixtureStep = defineFixtureStep({
  name: 'ticket.templates',
  after: ['channel.stores'],
  async load(tx, fixture) {
    for (const [index, item] of fixture.templates.entries()) {
      const storeIds = item.stores.map((key) => {
        const store = fixture.stores.find((s) => s.key === key);
        if (!store) throw new Error(`模板示例数据里的店铺不存在：${key}`);
        return store.id;
      });
      // 列表按建立先后：同一天更新的按示例数据的顺序
      const at = new Date(new Date(item.updatedAt).getTime() + index);
      await tx.db
        .insert(template)
        .values({
          id: item.id,
          name: item.name,
          purpose: item.purpose,
          language: item.language,
          platform: item.platform,
          storeIds,
          body: item.body,
          createdAt: at,
          updatedAt: at,
          updatedByName: null,
        })
        .onConflictDoNothing();
    }
  },
});
