import { z } from 'zod';
import { defineEvent } from '../core';

/*
 * aftersales 发出的领域事件（ADR 0008：任务表即发件箱，在业务事务里 tx.publish；规格 1.2 事件扇出，订阅登记在组装根
 * apps/server/src/jobs.ts 的注册表；合并期规格「aftersales · 事件」）。单独成文件，订阅方只经 aftersales/index.ts 拿到定义。
 */

/**
 * 领域事件「售后单已完成」（规格 1.3 留痕迹一类，合并期待办 04）：设为已完成立即生效，满 10 秒（5 秒窗口 + 5 秒宽限）没被撤销时
 * 由 aftersales.time_limits settle 时才发；撤销了不发。本期还没有订阅方
 */
export const aftersalesCompletedEvent = defineEvent(
  'aftersales.completed',
  z.object({ aftersalesId: z.uuid(), completedAt: z.iso.datetime({ offset: true }) }),
);
