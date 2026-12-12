import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  devDingtalkScanResponseSchema,
  devMembersResponseSchema,
  dingtalkLoginStartSchema,
  roleByLabel,
  roles,
  type Role,
} from '@forcome/contracts';
import { getDemoFixture } from '@forcome/fixtures';
import { sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import type { JobOptions } from 'pg-boss';
import { createApp, type AppDeps } from '../src/app';
import { installFakeModelDefaults } from '../src/fake-models';
import type { ServerDeps } from '../src/deps';
import { fixtureSteps } from '../src/fixture-steps';
import { runImportAftersalesCommand } from '../src/import-aftersales-command';
import {
  createFeeds,
  createJobHandlers,
  eventRegistry,
  jobDefinitions,
  mailReplayPipelineJobs,
} from '../src/jobs';
import { runMailReplayCommand } from '../src/mail-replay-command';
import {
  importAftersalesHistory,
  parseHistoryMapping,
  readHistorySheet,
  type HistoryCell,
  type HistoryImportReport,
  type HistoryMapping,
  type HistorySheet,
} from '../src/modules/aftersales';
import {
  gmailPollJob,
  imapPollJob,
  listOrderStores,
  listReceivedMail,
  registerSenderRule,
  type ManualSyncWait,
  type ReceivedMail,
  type SenderRule,
} from '../src/modules/channel';
import { findAuditRecords, type AuditQuery, type AuditRecord } from '../src/modules/core/audit';
import {
  createChangeFeed,
  ensureQueues,
  loadFixtures,
  ManualClock,
  silentLogger,
  startRuntime,
  SYSTEM_STORE_SCOPE,
  transaction,
  type AnyJobHandler,
  type AppEnv,
  type EventRegistry,
  type Feed,
  type FixtureLoadReport,
  type JobDefinition,
  type Runtime,
} from '../src/modules/core';
import {
  databaseCredentialVault,
  IntegrationClients,
  seedFixtureMailboxAuthCodes,
  type AnyClientDefinition,
} from '../src/modules/integration';
import {
  findOrder,
  findOrdersByEmail,
  type MirroredOrder,
  type OrderRef,
} from '../src/modules/order';
import {
  createMember,
  orgMembersFixtureStep,
  type AccessVariables,
  type NavBadgeCounters,
  type NewMember,
} from '../src/modules/org';
import { ticketTimeLimitsJob } from '../src/modules/ticket';
import type { PublishGate } from '../src/modules/ai';
import { approvalTimeLimitsJob } from '../src/modules/approval';
import { resetInboundData, type InboundResetReport } from '../src/reset-inbound-data';
import { createApiClient, type ApiClient, type RequestHandler } from './api-client';
import { createTestDatabase } from './database';
import sampleMappingJson from './fixtures/history-import/mapping.json' with { type: 'json' };
import {
  dropQueuedJobs,
  exhaustQueuedJobs,
  runQueuedJobs,
  type ExhaustReport,
  type JobRunReport,
  type QueueRef,
  type RunJobsOptions,
} from './run-jobs';

/*
 * 主接缝的测试工具（规格「测试接缝」，待办 02）：每个测试文件一个独立的库（从迁移好的模板复制），
 * 在测试进程内直接调用 Hono 应用，外部客户端全部是 Fake，时间由手动时钟控制，后台任务由测试同步跑完。
 * 用法见 dev-login.int.test.ts（示范用例）与 harness.int.test.ts。
 */

/** 售后登记表的合成样本的映射表（test/fixtures/history-import/mapping.json），t.importAftersales 默认用它 */
export const SAMPLE_HISTORY_MAPPING = parseHistoryMapping(sampleMappingJson, 'mapping.json');

/** 要导入的售后登记表：一个文件（.xlsx / .csv），或测试里现造的几行（按表头给值，没给的列为空） */
export type HistoryImportSource =
  { readonly file: string } | { readonly rows: readonly Readonly<Record<string, HistoryCell>>[] };

export interface HistoryImportRunOptions {
  /** 默认是合成样本的映射表 */
  readonly mapping?: HistoryMapping;
  readonly dryRun?: boolean;
}

/** 现造的几行 → 一张表：表头是映射表用到的全部列加上各行出现过的列，第 1 行是表头，数据从第 2 行起 */
function sheetOfRows(
  rows: readonly Readonly<Record<string, HistoryCell>>[],
  mapping: HistoryMapping,
): HistorySheet {
  const mapped = Object.values(mapping.columns).flatMap((names) =>
    names === undefined ? [] : Array.isArray(names) ? names : [names],
  );
  const header = [
    ...new Set([...mapping.rowKey, ...mapped, ...rows.flatMap((row) => Object.keys(row))]),
  ];
  return {
    name: '测试数据',
    header,
    rows: rows.map((row, index) => ({ row: index + 2, cells: header.map((h) => row[h] ?? null) })),
  };
}

/** 测试库里加密动态凭据的主密钥（32 字节；只在测试里，真实环境是 CREDENTIAL_MASTER_KEY） */
export const TEST_CREDENTIAL_MASTER_KEY = Buffer.alloc(32, 0x5a);

/** 模板库里已有的队列（global-setup 的迁移照 jobDefinitions 建） */
const templateQueues: ReadonlySet<string> = new Set(jobDefinitions.map((job) => job.name));

/** 测试请求的来源 IP（经 X-Forwarded-For 传给应用，审计里记它） */
export const TEST_CLIENT_IP = '10.20.3.27';

/** 默认时刻：原型演示时刻 2026-09-11 周五 10:20 北京时间 */
export const DEMO_NOW = getDemoFixture().meta.now;

export interface StartTestHarnessOptions {
  /**
   * 运行环境，默认 test。设为 production 时应用按生产环境组装（不挂开发登录、外部客户端不给 Fake），
   * 用来验证「生产环境不允许」之类的行为；测试工具另用一个非生产的应用实例（同一个库）只为开发登录建会话，
   * 示例数据也按测试环境灌入——这些都是测试准备，被测的接口仍是生产配置的那一个。
   */
  readonly appEnv?: AppEnv;
  /** 时钟起点，默认演示时刻 */
  readonly now?: string;
  /** 后台任务处理器，默认 jobs.ts 组装的全部处理器；测试工具自己的测试会换成示范处理器 */
  readonly jobHandlers?: (deps: ServerDeps) => readonly AnyJobHandler[];
  /** 常驻拉取（Gmail 推送等），默认 jobs.ts 组装的全部拉取源 */
  readonly feeds?: (deps: ServerDeps) => readonly Feed[];
  /**
   * 事件注册表，默认 jobs.ts 的 eventRegistry（同生产）；测试工具与事件扇出的测试换成自己的示范订阅（处理者随 jobHandlers 给）
   */
  readonly events?: EventRegistry;
  /** 外部客户端清单，默认 integration 登记的全部客户端 */
  readonly clientDefinitions?: readonly AnyClientDefinition[];
  /**
   * 测试自己定义的示范接口（挂在应用上，与正式接口同一套会话与错误处理）：用来以「第一个使用者」的身份
   * 验证还没有业务接口使用的公共工具，例如店铺范围与财务字段过滤（access-tools.int.test.ts）
   */
  readonly routes?: (deps: ServerDeps) => Hono<{ Variables: AccessVariables }>;
  /** 实时推送（/api/live）的心跳间隔，默认同生产（25 秒）；测试会话在推送中途结束时调短 */
  readonly liveHeartbeatMs?: number;
  /** 导航角标的计数函数，默认同生产（app.ts 挂上的）；角标接口的测试换成假的计数 */
  readonly navBadgeCounters?: NavBadgeCounters;
  /**
   * 坐席手动发送开头等邮箱同步的节奏（规格 3.5，最多 5 秒、每 0.5 秒），默认不等（NO_SYNC_WAIT：照样排一次同步，不等它）——
   * 测试的任务是串行跑的，等的时候同步任务跑不了，干等只会让每封手动发送慢 5 秒。专测这段等待的用例给假的 sleep（待办 11）
   */
  readonly outboundSyncWait?: ManualSyncWait;
  /**
   * 处理说明的发布门（合并期待办 43），默认同组装根（模型用 Fake 的测试环境放行）；发布与回滚的测试换成 FakePublishGate 的过与不过
   */
  readonly publishGate?: PublishGate;
}

/** 测试默认的手动发送等同步：不等 */
export const NO_SYNC_WAIT: ManualSyncWait = {
  maxMs: 0,
  pollMs: 500,
  sleep: () => Promise.resolve(),
};

/**
 * 以谁登录：角色（中文名如「客服主管」或标识如 supervisor，取示例数据里第一位有该角色的成员）、
 * 示例成员 key（如 { member: 'liting' }）或成员 id（如 t.addMember 返回的 { memberId }）
 */
export type LoginTarget = string | { readonly member: string } | { readonly memberId: string };

export interface TestHarness {
  /** 手动时钟：set 设到任意时刻，advance 向前推进；接口与任务里的「当前时间」都取它 */
  readonly clock: ManualClock;
  /** 本测试的外部客户端：clients.fake(定义) 拿到 Fake，往里放数据、注入故障 */
  readonly clients: IntegrationClients;
  /** 未登录的进程内 HTTP 客户端 */
  readonly api: ApiClient;
  /** 底层运行时；只给测试工具自己与少数需要直接排任务的场景用，业务断言走接口 */
  readonly runtime: Runtime;
  /** 经开发登录以某个角色或成员登录，返回带会话的客户端；每次调用都是一个新会话 */
  loginAs(target: LoginTarget, options?: { ip?: string }): Promise<ApiClient>;
  /**
   * 钉钉扫码登录（Fake 钉钉，待办 05）：像浏览器一样开一次登录（拿到 state 的 Cookie）→ 模拟这位钉钉用户在手机上扫码确认
   * （开发工具 /api/dev/dingtalk/scan）→ 带着授权码与 state 换会话。返回这个浏览器与换会话的响应（被拒、失败也照常返回）。
   * 示例成员的钉钉用户 ID 是夹具的 key（如 liting）；通讯录里的人见 Fake 钉钉（t.clients.fake(dingtalkClient)）
   */
  scanLogin(
    dingtalkUserId: string,
    options?: { ip?: string },
  ): Promise<{ client: ApiClient; response: Response }>;
  /**
   * 新增一位成员（多角色、店铺范围受限等示例数据里没有的情形），返回成员 id。经 org 的 createMember 直接建（P20 成员管理随 06）；
   * 要扫码登录的给出 dingtalkUserId，并在 Fake 钉钉的通讯录里放一个同 ID 的人（否则对账会把他当成离职）。
   */
  addMember(member: Omit<NewMember, 'id'>): Promise<string>;
  /**
   * 同步把 worker 跑到空闲（见 run-jobs.ts）：先拉常驻拉取源（如 Fake Gmail 的推送通知），再跑已排队的任务，
   * 反复直到都空闲；有任务失败默认抛错
   */
  runJobs(options?: RunJobsOptions): Promise<JobRunReport>;
  /**
   * 像 worker 那样在当前时钟做一次时限扫描：先排一次邮箱轮询（Gmail 每 5 分钟的 history.list 兜底与 163 企业邮箱每 5 分钟的检查，
   * 同步记录随之前进到此刻）并跑完，
   * 再排每分钟的时限扫描（ticket.time_limits；待办 23 起另有 approval.time_limits）并跑到空闲。按时关闭要店铺的邮箱已同步到到期时刻（待办 33），只排扫描不轮询时到期的工单不关
   */
  scanTimeLimits(options?: RunJobsOptions): Promise<JobRunReport>;
  /**
   * 「掐掉正常推进」之一：事件不发（规格 Testing「每个非终态的兜底」）——删掉这些队列里还没开始的任务，像事件从没送到；
   * 返回删了几条。只删给出的队列（例：只掐掉某个订阅方，同一事件的别的订阅方照常）
   */
  dropJobs(...queues: QueueRef[]): Promise<number>;
  /**
   * 「掐掉正常推进」之二：处理者抛错直到重试用尽——这些队列里的任务不经处理者直接记失败，不管重试间隔，直到用尽进入 failed
   * （订阅队列的同时进死信）。随后推时钟、排兜底扫描，断言对象被推进了或交给了人
   */
  exhaustJobs(...queues: QueueRef[]): Promise<ExhaustReport>;
  /** 直接排一个任务（例如模拟每分钟扫描的定时触发），随后用 runJobs 跑 */
  enqueue<T extends object>(
    job: JobDefinition<T>,
    payload: T,
    options?: JobOptions,
  ): Promise<string | null>;
  /** 把 Fake 全部重置到初始状态（数据、故障、调用记录） */
  resetFakes(): void;
  /** 灌示例数据夹具（按各模块登记的加载步骤；同 pnpm db:seed，示例 163 企业邮箱另存模拟授权码） */
  loadFixtures(): Promise<FixtureLoadReport>;
  /**
   * 把示例数据的进线邮箱都改成 Gmail（示例里 Forcome Auto 的 amz-auto@forcome.com 是 163 企业邮箱，待办 35）：测 Gmail 收信、
   * 又要用到它的用例在灌完示例数据、开始监听之前调用（163 企业邮箱的收信见 qiye163-mail.int.test.ts）
   */
  useGmailForFixtureMailboxes(): Promise<void>;
  /**
   * 按动作或对象取原始审计记录（core.audit_log 的行，不经查看范围与财务字段过滤），核对写入了什么。
   * P27 看到的样子（10.2 过滤、写成中文、「已隐藏」）经接口 GET /api/audit 断言，见 audit-log.int.test.ts
   */
  auditRecords(query?: AuditQuery): Promise<AuditRecord[]>;
  /**
   * 登记一条来源规则（第一期没有维护页面，规则随迁移与示例数据登记；测试里登记示例数据没有的，例如其他供应商）
   */
  addSenderRule(rule: SenderRule & { readonly label: string }): Promise<void>;
  /** 收取的邮件（含归档的平台通知与营销，按到达时间先后；第一期没有查看页面，用它核对「归档不丢信」） */
  receivedMail(filter?: { readonly mailbox?: string }): Promise<ReceivedMail[]>;
  /**
   * 在某店铺内按订单名或平台订单号查订单（order 的 findOrder，系统操作的范围：归并等后台流程就这样调用，待办 11）：
   * 镜像没有、给的是订单名时按订单名补拉并入库。第一期没有查订单的页面，订单镜像的效果经它核对
   */
  findOrder(storeId: string, ref: OrderRef): Promise<MirroredOrder | null>;
  /** 在某店铺内按客户邮箱反查订单（order 的 findOrdersByEmail，只查镜像，R-ST-03） */
  ordersByEmail(storeId: string, email: string): Promise<MirroredOrder[]>;
  /** 重放来信（运维命令 reset-inbound 的同一个函数，按本测试的运行环境：生产环境拒绝） */
  resetInbound(): Promise<InboundResetReport>;
  /**
   * 售后登记表导入（运维命令 import-aftersales 的同一个函数，待办 27）：历史导入的售后单都经它进库，效果经主接缝核对
   * （ADR 0005 修订：运维命令经测试工具调用，同 t.resetInbound）。映射表默认是合成样本的。
   */
  importAftersales(
    source: HistoryImportSource,
    options?: HistoryImportRunOptions,
  ): Promise<HistoryImportReport>;
  /**
   * 按命令行参数执行售后登记表导入命令（入口 import-aftersales 的同一个函数，连的是本测试的库），返回退出码与输出；
   * 核对参数、退出码与随镜像打包的默认映射表
   */
  runImportCommand(
    argv: readonly string[],
  ): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  /**
   * 按命令行参数执行历史邮件回放命令（入口 mail-replay 的同一个函数，待办 26）：连本测试的库，用本测试的外部客户端（Fake Gmail）
   * 与任务处理器；实时的「当前时间」取手动时钟。测试里没有常驻的 worker（runJobs 只在调用时跑），workerRunning 模拟有 worker 连着。
   * 返回退出码与输出
   */
  runMailReplay(
    argv: readonly string[],
    options?: {
      readonly workerRunning?: boolean | (() => boolean);
      readonly pageSize?: number;
    },
  ): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  /** 关闭连接并删除本测试的库 */
  close(): Promise<void>;
}

export async function startTestHarness(
  options: StartTestHarnessOptions = {},
): Promise<TestHarness> {
  const appEnv = options.appEnv ?? 'test';
  // 测试准备（灌示例数据、开发登录建会话）用的环境：生产配置下也按测试环境做
  const setupEnv: AppEnv = appEnv === 'production' ? 'test' : appEnv;
  const database = await createTestDatabase();
  const clock = new ManualClock(options.now ?? DEMO_NOW);
  // 来信附件（待办 09）：每个测试库一个临时目录，关闭时删掉
  const attachmentDir = await mkdtemp(join(tmpdir(), 'forcome-attachments-'));
  const started = await startRuntime(database.url, {
    role: 'api',
    logger: silentLogger,
    events: options.events ?? eventRegistry,
    clock,
    poolMax: 5,
    attachmentDir,
  }).catch(async (error: unknown) => {
    await database.drop();
    await rm(attachmentDir, { recursive: true, force: true });
    throw error;
  });
  const { runtime } = started;
  // 数据变化的通知（/api/live）：与 api 进程一样用一条专门的连接 LISTEN 本测试的库，有人连上推送时才连
  const changes = createChangeFeed(database.url, silentLogger, { retryMs: 200 });
  async function close(): Promise<void> {
    try {
      await changes.close();
      await started.stop({ graceful: false });
    } finally {
      await database.drop();
      await rm(attachmentDir, { recursive: true, force: true });
    }
  }

  const clients = new IntegrationClients({
    appEnv,
    definitions: options.clientDefinitions,
    // 真实现的「当前时间」也走手动时钟；动态凭据用测试主密钥加密存进本测试的库（Shopify 凭据没配置，真实接口为未连接）
    clock,
    credentialVault: databaseCredentialVault(runtime, TEST_CREDENTIAL_MASTER_KEY),
  });
  // Fake 模型的默认应答与 api、worker 同一套（translate 的原文语言按正文检测）
  installFakeModelDefaults(clients);
  const deps: ServerDeps = {
    runtime,
    logger: silentLogger,
    config: { appEnv, devLoginEnabled: appEnv !== 'production' },
    clients,
    outboundSyncWait: options.outboundSyncWait ?? NO_SYNC_WAIT,
  };
  let app: RequestHandler;
  let handlers: readonly AnyJobHandler[];
  let feeds: readonly Feed[];
  try {
    const appDeps: AppDeps = {
      ...deps,
      changes,
      liveHeartbeatMs: options.liveHeartbeatMs,
      navBadgeCounters: options.navBadgeCounters,
      publishGate: options.publishGate,
    };
    const main = createApp(appDeps);
    if (options.routes) main.route('/', options.routes(deps));
    app = main;
    if (appEnv === 'production') {
      // 生产配置的应用没有开发登录：/api/dev/* 交给同一个库上的非生产实例，换出的会话两边通用
      const login = createApp({
        ...appDeps,
        config: { appEnv: setupEnv, devLoginEnabled: true },
      });
      app = {
        request: (input, init) =>
          input.startsWith('/api/dev/') ? login.request(input, init) : main.request(input, init),
      };
    }
    // 开发登录从成员表选人：每个测试库先灌示例成员（与 pnpm db:seed 同一个加载步骤）
    await loadFixtures(runtime, {
      appEnv: setupEnv,
      fixture: getDemoFixture(),
      steps: [orgMembersFixtureStep],
    });
    handlers = (options.jobHandlers ?? createJobHandlers)(deps);
    feeds = (options.feeds ?? createFeeds)(deps);
    // 模板库已建好 jobs.ts 登记的队列（每个队列建一次要两趟数据库往返，不重复建）；测试自己的处理器在这里补建
    await ensureQueues(
      runtime.boss,
      handlers.map((h) => h.job).filter((job) => !templateQueues.has(job.name)),
    );
  } catch (error) {
    await close();
    throw error;
  }
  const api = createApiClient(app, { ip: TEST_CLIENT_IP });

  function roleOf(name: string): Role {
    const role = roleByLabel(name) ?? roles.find((r) => r === name);
    if (!role) throw new Error(`没有角色「${name}」`);
    return role;
  }

  /** 都以开发登录接口列出的成员（成员表里的在职成员）为准 */
  async function memberId(target: LoginTarget): Promise<string> {
    if (typeof target === 'object' && 'memberId' in target) return target.memberId;
    const res = await api.get('/api/dev/members');
    const { members } = devMembersResponseSchema.parse(await res.json());
    if (typeof target === 'string') {
      // 优先取示例数据里第一位有该角色的成员（坐席是李婷），其次是测试里新增的成员
      const role = roleOf(target);
      const candidates = members.filter((m) => m.roles.includes(role));
      const fixtureOrder = getDemoFixture().members.map((m) => m.id);
      const rank = (id: string) =>
        fixtureOrder.includes(id) ? fixtureOrder.indexOf(id) : fixtureOrder.length;
      const member = candidates.sort((a, b) => rank(a.id) - rank(b.id))[0];
      if (!member) throw new Error(`没有角色为「${target}」的成员可以登录`);
      return member.id;
    }
    const fixture = getDemoFixture().members.find((m) => m.key === target.member);
    if (!fixture) throw new Error(`示例数据里没有成员 ${target.member}`);
    if (!members.some((m) => m.id === fixture.id)) {
      throw new Error(`成员 ${target.member}（${fixture.role}）不在开发登录的可选成员里`);
    }
    return fixture.id;
  }

  return {
    clock,
    clients,
    api,
    runtime,

    async loginAs(target, loginOptions = {}) {
      const id = await memberId(target);
      const client = createApiClient(app, { ip: loginOptions.ip ?? TEST_CLIENT_IP });
      const res = await client.post('/api/dev/login', { memberId: id });
      if (res.status !== 200) {
        throw new Error(`开发登录失败（${res.status}）：${await res.text()}`);
      }
      return client;
    },

    async scanLogin(dingtalkUserId, loginOptions = {}) {
      const client = createApiClient(app, { ip: loginOptions.ip ?? TEST_CLIENT_IP });
      const start = await client.post('/api/auth/dingtalk/start');
      if (start.status !== 200)
        throw new Error(`开始扫码登录失败（${start.status}）：${await start.text()}`);
      const { state } = dingtalkLoginStartSchema.parse(await start.json());
      const scan = await client.post('/api/dev/dingtalk/scan', { userId: dingtalkUserId });
      if (scan.status !== 200)
        throw new Error(`模拟扫码失败（${scan.status}）：${await scan.text()}`);
      const { authCode } = devDingtalkScanResponseSchema.parse(await scan.json());
      const response = await client.post('/api/auth/dingtalk/login', { authCode, state });
      return { client, response };
    },

    addMember: (member) => transaction(runtime, (tx) => createMember(tx, member)),

    runJobs: (runOptions) => runQueuedJobs(runtime, { handlers, feeds }, silentLogger, runOptions),

    scanTimeLimits: async (runOptions) => {
      const worker = { handlers, feeds };
      await transaction(runtime, async (tx) => {
        await tx.enqueue(gmailPollJob, {});
        await tx.enqueue(imapPollJob, {});
      });
      const polled = await runQueuedJobs(runtime, worker, silentLogger, runOptions);
      await transaction(runtime, async (tx) => {
        await tx.enqueue(ticketTimeLimitsJob, {});
        await tx.enqueue(approvalTimeLimitsJob, {});
      });
      const scanned = await runQueuedJobs(runtime, worker, silentLogger, runOptions);
      return {
        completed: [...polled.completed, ...scanned.completed],
        failed: [...polled.failed, ...scanned.failed],
      };
    },

    dropJobs: (...queues) => dropQueuedJobs(runtime, queues),

    exhaustJobs: (...queues) => exhaustQueuedJobs(runtime, queues),

    enqueue: (job, payload, jobOptions) =>
      transaction(runtime, (tx) => tx.enqueue(job, payload, jobOptions)),

    resetFakes: () => clients.resetFakes(),

    async loadFixtures() {
      const fixture = getDemoFixture();
      const report = await loadFixtures(runtime, {
        appEnv: setupEnv,
        fixture,
        steps: fixtureSteps,
      });
      await seedFixtureMailboxAuthCodes(runtime, clients.credentialVault, fixture);
      return report;
    },

    async useGmailForFixtureMailboxes() {
      await runtime.db.execute(sql`
        UPDATE channel.store_mailbox SET provider = 'gmail', imap_host = NULL, imap_port = NULL,
               smtp_host = NULL, smtp_port = NULL
         WHERE provider <> 'gmail'`);
    },

    auditRecords: (query) => findAuditRecords(runtime.db, query),

    addSenderRule: (rule) => transaction(runtime, (tx) => registerSenderRule(tx, rule)),

    receivedMail: (filter) => listReceivedMail(runtime.db, SYSTEM_STORE_SCOPE, filter),

    async findOrder(storeId, ref) {
      const store = (await listOrderStores(runtime.db)).find((s) => s.id === storeId);
      if (!store) throw new Error(`没有店铺 ${storeId}`);
      return findOrder(runtime, clients, SYSTEM_STORE_SCOPE, store, ref);
    },

    ordersByEmail: (storeId, email) =>
      findOrdersByEmail(runtime.db, SYSTEM_STORE_SCOPE, { storeId, email }),

    resetInbound: () => resetInboundData(runtime, appEnv),

    async importAftersales(source, importOptions = {}) {
      const mapping = importOptions.mapping ?? SAMPLE_HISTORY_MAPPING;
      const sheet =
        'file' in source
          ? await readHistorySheet(source.file, {
              sheet: mapping.sheet,
              headerRow: mapping.headerRow,
            })
          : sheetOfRows(source.rows, mapping);
      return importAftersalesHistory(runtime, sheet, mapping, { dryRun: importOptions.dryRun });
    },

    async runMailReplay(argv, replayOptions = {}) {
      let stdout = '';
      let stderr = '';
      const exitCode = await runMailReplayCommand(argv, {
        startRuntime: () =>
          Promise.resolve({
            runtime,
            clients,
            handlers,
            logger: silentLogger,
            stop: () => Promise.resolve(),
          }),
        io: {
          stdout: (text) => {
            stdout += text;
          },
          stderr: (text) => {
            stderr += text;
          },
        },
        pipelineJobs: mailReplayPipelineJobs,
        appEnv,
        workerRunning: () => {
          const running = replayOptions.workerRunning ?? false;
          return Promise.resolve(typeof running === 'function' ? running() : running);
        },
        sleep: () => Promise.resolve(),
        pageSize: replayOptions.pageSize,
      });
      return { exitCode, stdout, stderr };
    },

    async runImportCommand(argv) {
      let stdout = '';
      let stderr = '';
      const exitCode = await runImportAftersalesCommand(
        argv,
        () => Promise.resolve({ runtime, stop: () => Promise.resolve() }),
        {
          stdout: (text) => {
            stdout += text;
          },
          stderr: (text) => {
            stderr += text;
          },
        },
      );
      return { exitCode, stdout, stderr };
    },

    close,
  };
}
