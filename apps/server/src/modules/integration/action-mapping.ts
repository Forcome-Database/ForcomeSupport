import {
  ACTION_MAPPING_DEFAULTS,
  ACTION_RISK_LEVELS,
  ACTION_UNSUPPORTED_REASON,
  actionCellEditable,
  actionExecutorLabel,
  actionPlatforms,
  SHOPIFY_WRITE_DENIED,
  unifiedActionLabels,
  unifiedActions,
  type ActionExecutor,
  type ActionMapping,
  type ActionMappingCell,
  type ActionMappingUpdate,
  type ActionPlatform,
  type ActionRiskLevel,
  type UnifiedAction,
} from '@forcome/contracts';
import { and, eq } from 'drizzle-orm';
import {
  FieldValidationError,
  OptimisticLockError,
  recordAudit,
  type Actor,
  type DbExecutor,
  type Tx,
} from '../core';
import type { IntegrationClients, StoreClientSelection } from './clients';
import { connectionStatus, type ConnectionLevel } from './connection-health';
import { actionMapping } from './schema';
import { shopifyWriteAccess } from './shopify-scopes';

/*
 * P22 动作映射（规格 3.2 integration.action_mapping、actionCapability；待办 23）。没保存过的格取契约的默认映射（原型 SettingsActions）；
 * 只有经审批执行的写动作在接口上的格可以改：改成人工操作清单（资质没到位时，批准后不调接口、生成清单由执行人回填，R-AP-08），
 * 资质到位后改回接口。风险等级只能全局配置，不按格改。
 */

type CellKey = `${UnifiedAction}:${ActionPlatform}`;

interface SavedCell {
  readonly executor: ActionExecutor;
  readonly version: number;
}

async function savedCells(db: DbExecutor): Promise<Map<CellKey, SavedCell>> {
  const rows = await db
    .select({
      action: actionMapping.action,
      platform: actionMapping.platform,
      executor: actionMapping.executor,
      version: actionMapping.version,
    })
    .from(actionMapping);
  return new Map(rows.map((r) => [`${r.action}:${r.platform}`, r]));
}

function cellOf(
  saved: Map<CellKey, SavedCell>,
  action: UnifiedAction,
  platform: ActionPlatform,
): SavedCell {
  return (
    saved.get(`${action}:${platform}`) ?? {
      executor: ACTION_MAPPING_DEFAULTS[action][platform],
      version: 0,
    }
  );
}

/** 映射到积加、17TRACK 的格旁标连接状态（K7：积加连接异常时查库存、创建售后出库单两行标「连接异常」） */
async function connectionsOf(
  db: DbExecutor,
  now: Date,
): Promise<Partial<Record<ActionExecutor, ConnectionLevel>>> {
  return {
    jijia: await connectionStatus(db, { platform: 'jijia', storeId: null }, now),
    track17: await connectionStatus(db, { platform: 'track17', storeId: null }, now),
  };
}

/** GET /api/settings/action-mapping 的内容：10 行 × 两类店铺 */
export async function actionMappingView(db: DbExecutor, now: Date): Promise<ActionMapping> {
  const saved = await savedCells(db);
  const connections = await connectionsOf(db, now);
  return {
    rows: unifiedActions.map((action) => {
      const cell = (platform: ActionPlatform): ActionMappingCell => {
        const { executor, version } = cellOf(saved, action, platform);
        const editable = actionCellEditable(action, platform);
        const interfaceExecutor = ACTION_MAPPING_DEFAULTS[action][platform];
        return {
          executor,
          label: actionExecutorLabel(action, platform, executor),
          editable,
          options: editable
            ? ([interfaceExecutor, 'manual_task'] as const).map((option) => ({
                executor: option,
                label: actionExecutorLabel(action, platform, option),
              }))
            : [],
          connection: connections[executor] ?? null,
          unsupportedReason: executor === 'unsupported' ? ACTION_UNSUPPORTED_REASON : null,
          version,
        };
      };
      return {
        action,
        label: unifiedActionLabels[action],
        riskLevel: ACTION_RISK_LEVELS[action],
        amazon: cell('amazon'),
        shopify: cell('shopify'),
        execution: ACTION_MAPPING_DEFAULTS[action].execution,
      };
    }),
  };
}

/**
 * 底部统一保存（PUT）：只收能改的格、只能在「该格的接口」与人工操作清单之间改；每一格按读到的版本条件写入，
 * 任何一格对不上整批回滚（409）。记一条审计（设置 · 修改动作映射），前后值为改动的格
 */
export async function saveActionMapping(
  tx: Tx,
  actor: Actor,
  update: ActionMappingUpdate,
): Promise<void> {
  const errors: Record<string, string> = {};
  for (const [index, change] of update.changes.entries()) {
    const allowed = [ACTION_MAPPING_DEFAULTS[change.action][change.platform], 'manual_task'];
    if (!actionCellEditable(change.action, change.platform)) {
      errors[`changes.${index}`] = `${unifiedActionLabels[change.action]}在这类店铺上不能改映射`;
    } else if (!allowed.includes(change.executor)) {
      errors[`changes.${index}`] = '只能改成该平台的接口或人工操作清单';
    }
  }
  if (Object.keys(errors).length > 0) throw new FieldValidationError(errors);

  const saved = await savedCells(tx.db);
  const before: { action: UnifiedAction; platform: ActionPlatform; executor: ActionExecutor }[] =
    [];
  const after: typeof before = [];
  for (const change of update.changes) {
    const current = cellOf(saved, change.action, change.platform);
    if (current.version !== change.version) {
      throw new OptimisticLockError(
        'integration.action_mapping',
        `${change.action}:${change.platform}`,
      );
    }
    if (current.executor === change.executor) continue;
    const riskLevel: ActionRiskLevel = ACTION_RISK_LEVELS[change.action];
    if (current.version === 0) {
      const [row] = await tx.db
        .insert(actionMapping)
        .values({
          action: change.action,
          platform: change.platform,
          executor: change.executor,
          riskLevel,
          version: 1,
          updatedBy: actor.kind === 'member' ? actor.memberId : null,
          updatedAt: tx.now,
        })
        .onConflictDoNothing()
        .returning({ id: actionMapping.id });
      if (!row) {
        throw new OptimisticLockError(
          'integration.action_mapping',
          `${change.action}:${change.platform}`,
        );
      }
    } else {
      const [row] = await tx.db
        .update(actionMapping)
        .set({
          executor: change.executor,
          riskLevel,
          version: current.version + 1,
          updatedBy: actor.kind === 'member' ? actor.memberId : null,
          updatedAt: tx.now,
        })
        .where(
          and(
            eq(actionMapping.action, change.action),
            eq(actionMapping.platform, change.platform),
            eq(actionMapping.version, current.version),
          ),
        )
        .returning({ id: actionMapping.id });
      if (!row) {
        throw new OptimisticLockError(
          'integration.action_mapping',
          `${change.action}:${change.platform}`,
        );
      }
    }
    before.push({ action: change.action, platform: change.platform, executor: current.executor });
    after.push({ action: change.action, platform: change.platform, executor: change.executor });
  }
  if (after.length === 0) return;
  await recordAudit(tx, actor, {
    action: 'setting.action_mapping',
    objectType: 'setting',
    objectId: 'action_mapping',
    objectLabel: '动作映射',
    before: { cells: before },
    after: { cells: after },
  });
}

/** actionCapability 的结果：执行方式、风险等级；不能执行时写明原因（Shopify 没授权 write_orders） */
export interface ActionCapability {
  readonly action: UnifiedAction;
  readonly platform: ActionPlatform;
  readonly executor: ActionExecutor;
  readonly riskLevel: ActionRiskLevel;
  /** 接口当前能不能用：没授权 write_orders 的 Shopify 店铺写动作为 false；人工操作清单、平台不支持不看这一项 */
  readonly available: boolean;
  readonly reason: string | null;
}

/** 要 write_orders 的 Shopify 写动作（orderUpdate、refundCreate、orderCancel） */
const SHOPIFY_WRITE_ACTIONS: readonly UnifiedAction[] = [
  'order_note',
  'refund',
  'change_address',
  'cancel',
];

/**
 * 该店铺该动作的执行方式与风险等级（规格 3.2 actionCapability）：读 P22 映射，Shopify 店铺的写动作另看 accessScopes
 * （缓存 10 分钟，shopify-scopes.ts）。approval 提交与执行前问它：映射到人工操作清单的不调接口
 */
export async function actionCapability(
  db: DbExecutor,
  clients: IntegrationClients,
  store: StoreClientSelection & { readonly id: string; readonly platform: ActionPlatform },
  action: UnifiedAction,
  now: Date,
): Promise<ActionCapability> {
  const saved = await savedCells(db);
  const { executor } = cellOf(saved, action, store.platform);
  const base = {
    action,
    platform: store.platform,
    executor,
    riskLevel: ACTION_RISK_LEVELS[action],
  };
  if (executor === 'shopify_admin' && SHOPIFY_WRITE_ACTIONS.includes(action)) {
    const granted = await shopifyWriteAccess(clients, store, now);
    if (granted === false) return { ...base, available: false, reason: SHOPIFY_WRITE_DENIED };
  }
  return {
    ...base,
    available: executor !== 'unsupported',
    reason: executor === 'unsupported' ? ACTION_UNSUPPORTED_REASON : null,
  };
}

/** 平台不在两类之内（店铺还没配平台）时的兜底：不认 */
export function isActionPlatform(value: string | null): value is ActionPlatform {
  return value !== null && (actionPlatforms as readonly string[]).includes(value);
}
