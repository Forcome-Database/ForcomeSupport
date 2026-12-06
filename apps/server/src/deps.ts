import type { ManualSyncWait } from './modules/channel';
import type { IntegrationClients } from './modules/integration';
import type { AppConfig, Logger, Runtime } from './modules/core';

/**
 * 接口与后台任务共用的进程级依赖（组装根）。入口（api.ts、worker.ts）按运行配置组装；
 * 测试（test/harness.ts）换成测试库、手动时钟与 Fake，被测代码拿到的就是这些替身。
 */
export interface ServerDeps {
  readonly runtime: Runtime;
  readonly logger: Logger;
  /** 自检的阈值（alerts）只有 worker 用；不给时用默认值（测试、api） */
  readonly config: Pick<AppConfig, 'appEnv' | 'devLoginEnabled'> &
    Partial<Pick<AppConfig, 'alerts'>>;
  /** 外部客户端（真实现或 Fake，ADR 0009 修订） */
  readonly clients: IntegrationClients;
  /**
   * 坐席手动发送开头等邮箱同步的节奏（规格 3.5，channel 的 MANUAL_SYNC_WAIT：最多 5 秒、每 0.5 秒）；不给用默认值。
   * 测试换成不等（任务是串行跑的，等的时候同步任务跑不了），只有专测这段等待的用例给假的 sleep（待办 11）
   */
  readonly outboundSyncWait?: ManualSyncWait;
}
