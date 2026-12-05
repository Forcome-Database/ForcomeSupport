import type { Role } from '@forcome/contracts';
import { eq, sql } from 'drizzle-orm';
import type { DbExecutor, Tx } from '../core';
import { teamSetting } from './schema';

/*
 * 团队的单项配置（PRD P20 页头右侧三项，合并期规格 3.3 org，待办 05 建数据与读接口）：备用审批人、销售对接人、安全事故通知对象。
 * 只有一行（id = team），迁移 0047 写入：备用审批人与销售对接人为空（P20 保存时要求填上），安全事故默认客服主管、售后负责人两个角色。
 * 读：审批人计算（待办 23–28）、批发摘要（第 18 片）、安全事故通知（第 10 片）与 notifyByRule 选人。
 * 写：P20 的编辑在待办 58（带校验、乐观锁与审计）；这里的 writeTeamSettings 只给测试与示例数据用，不经界面、不记审计。
 */

export interface TeamSettings {
  /** 备用审批人（成员 ID）；没设为 null */
  readonly backupApproverId: string | null;
  /** 销售对接人（成员 ID，不必有系统角色）；没设为 null */
  readonly salesContactId: string | null;
  /** 安全事故通知的角色（默认客服主管、售后负责人） */
  readonly safetyRoles: readonly Role[];
  /** 安全事故通知另加的人（成员 ID） */
  readonly safetyMemberIds: readonly string[];
  readonly version: number;
  readonly updatedAt: Date;
}

const TEAM = 'team';

/** 读团队的单项配置（迁移保证这一行在） */
export async function teamSettings(db: DbExecutor): Promise<TeamSettings> {
  const [row] = await db.select().from(teamSetting).where(eq(teamSetting.id, TEAM)).limit(1);
  if (!row) throw new Error('org.team_setting 没有 team 这一行（迁移 0047 写入）');
  return {
    backupApproverId: row.backupApproverId,
    salesContactId: row.salesContactId,
    safetyRoles: row.safetyRoles,
    safetyMemberIds: row.safetyMemberIds,
    version: row.version,
    updatedAt: row.updatedAt,
  };
}

/** 改团队的单项配置：只给测试与示例数据用（P20 的编辑在待办 58，带校验与审计）。时间取 tx.now，版本号加一 */
export async function writeTeamSettings(
  tx: Tx,
  patch: Partial<Omit<TeamSettings, 'version' | 'updatedAt'>>,
): Promise<void> {
  await tx.db
    .update(teamSetting)
    .set({
      ...('backupApproverId' in patch ? { backupApproverId: patch.backupApproverId } : {}),
      ...('salesContactId' in patch ? { salesContactId: patch.salesContactId } : {}),
      ...(patch.safetyRoles ? { safetyRoles: [...patch.safetyRoles] } : {}),
      ...(patch.safetyMemberIds ? { safetyMemberIds: [...patch.safetyMemberIds] } : {}),
      updatedAt: tx.now,
      version: sql`${teamSetting.version} + 1`,
    })
    .where(eq(teamSetting.id, TEAM));
}
