import { handleJob, subscribe, transaction, type AnyJobHandler, type Runtime } from '../core';
import { connectionChangedEvent, type ConnectionChanged } from '../integration';
import { notifyByRule } from './notifications';

/*
 * 积加、17TRACK 连接异常与恢复的通知（规格 3.2 integration.connection_changed 的订阅方 org，PRD 11.4「渠道连接异常」「渠道连接恢复」、
 * E-01；合并期第 7 片）：按角色发给全部在职的管理员与客服主管，不按店铺范围过滤；异常另发钉钉工作通知（notifyByRule 按 11.4 自动）。
 * 文案逐字照原型 StatesAdmin K7「积加、17TRACK 连接异常与恢复的站内通知」（connection-notices.test.ts 读原型核对）。
 * 亚马逊、Shopify 不走这里：沿用第一期订单同步在同一事务里直接发（order/sync-health.ts）。
 * 生产者：积加的 integration.jijia_poll（第 23 张）、17TRACK 的 integration.tracking_poll（随第 17 张接上）。补做了多少：17TRACK
 * 由 tracking_poll 给出补查的单号数；积加恢复时排队的动作由审批按连接状态继续执行（第 26 张），jijia_poll 不带数，通知写「已重新连接」
 */

/** 订阅 integration「连接异常 / 恢复」（队列 org.on_connection_changed） */
export const onConnectionChanged = subscribe(connectionChangedEvent, 'org');

/** K7 的站内通知写法（标题、说明、关联对象） */
export const CONNECTION_NOTICES = {
  jijia: {
    disconnected: { title: '积加连接异常', body: '连续 3 次调用失败，已批准的动作排队' },
    recovered: {
      title: '积加已恢复',
      body: (count: number | null) =>
        count === null ? '已重新连接' : `已重新连接，排队的 ${count} 个动作已按顺序执行`,
    },
    object: { type: 'channel', id: 'jijia', label: 'P18 · 积加 ERP' },
  },
  track17: {
    disconnected: { title: '17TRACK 连接异常', body: '连续 3 次查询失败，物流轨迹暂停更新' },
    recovered: {
      title: '17TRACK 已恢复',
      body: (count: number | null) =>
        count === null ? '已重新连接' : `已重新连接，补查 ${count} 个单号`,
    },
    object: { type: 'channel', id: 'track17', label: 'P18 · 17TRACK' },
  },
} as const;

/** 发一条连接异常或恢复的通知（同一事件重复投递时会再发一条：订阅处理者的重试只在出错时发生，出错的事务整体回滚） */
export async function notifyConnectionChanged(
  runtime: Runtime,
  event: ConnectionChanged,
): Promise<void> {
  const copy = CONNECTION_NOTICES[event.platform];
  await transaction(runtime, async (tx) => {
    if (event.change === 'abnormal') {
      await notifyByRule(
        tx,
        'channel_disconnected',
        {},
        { ...copy.disconnected, object: { ...copy.object } },
      );
      return;
    }
    await notifyByRule(
      tx,
      'channel_recovered',
      {},
      {
        title: copy.recovered.title,
        body: copy.recovered.body(event.count),
        object: { ...copy.object },
      },
    );
  });
}

/** org 的连接通知任务处理器（由 apps/server/src/jobs.ts 汇总） */
export function createConnectionNoticeHandlers(): AnyJobHandler[] {
  return [
    handleJob(onConnectionChanged, (payload, { runtime }) =>
      notifyConnectionChanged(runtime, payload),
    ),
  ];
}
