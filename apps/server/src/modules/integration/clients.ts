import type { AdapterMode } from '@forcome/contracts';
import { getDemoFixture, type DemoFixture } from '@forcome/fixtures';
import {
  clientModeVariable,
  defaultClientMode,
  defaultMailSendPolicy,
  defaultWriteGuardPolicy,
  systemClock,
  type AppConfig,
  type AppEnv,
  type Clock,
  type DingtalkCredentials,
  type DingtalkRobotConfig,
  type GoogleCredentials,
  type JijiaConfig,
  type Track17Config,
  type MailSendPolicy,
  type WriteGuardPolicy,
  type ShopifyCredentials,
  type AmazonSqsConfig,
  type SpApiCredentials,
  type NewApiCredentials,
} from '../core';
import { noCallRecords, type CallRecorder } from './call-records';
import type { CredentialVault } from './credential-vault';
import type {
  AnyClientDefinition,
  ClientDefinition,
  FakeClient,
  RealClientContext,
} from './definition';
import { MailRecipientGuard } from './mail-recipient-guard';
import {
  createModelRateLimiter,
  unlimitedModelRate,
  type ModelRateLimiter,
  type ModelRateProcess,
} from './model-rate-limit';
import { clientDefinitions } from './registry';
import { WriteGuard } from './write-guard';

/*
 * 外部客户端与 Fake（ADR 0009 修订，规格 integration 一节）：
 * - 每个外部系统定义一次（defineClient）：同一个接口 C，一个真实现、一个 Fake，登记在 registry.ts；
 * - 店铺级客户端（Gmail、订单）按店铺配置选择真实现或 Fake，全局客户端（钉钉、汇率）按环境变量
 *   CLIENT_MODE_<系统> 选择，不设时非生产用 Fake、生产用真实现；生产环境任何时候都不给 Fake；
 * - 一个进程一个 IntegrationClients，Fake 实例在其中共享：测试往 Fake 里放数据、注入故障，
 *   被测代码经同一个 IntegrationClients 取到的就是这个 Fake（apps/server/test/harness.ts）；
 *   全局客户端的真实现同样一个进程只建一次（缓存访问凭证、钉钉 Stream 的长连接），店铺级的真实现按店铺每次新建；
 * - 非生产环境的进程（本机开发、开发测试环境、Playwright 的 api）启动时，Fake 从示例数据夹具回放数据；
 *   api 与 worker 各有一份 Fake，靠同一份夹具保持一致。测试不自动回放，需要时自己调 replayFixtures。
 */

/** 生产环境要用 Fake（店铺配置写成了 Fake、或要取 Fake 实例） */
export class FakeNotAllowedError extends Error {
  override name = 'FakeNotAllowedError';
}

/** 店铺的客户端选择，来自 channel 的店铺配置（「真实 / Fake」只在非生产环境可设） */
export interface StoreClientSelection {
  /** 店铺 ID；还没保存的店铺（抽屉里按行测试 163 企业邮箱的连接，待办 35）为 null */
  readonly id: string | null;
  readonly adapterMode: AdapterMode;
  /** 平台标识（亚马逊卖家 ID / Shopify 店铺域名）：订单的真实现按它连店铺；Gmail 用不到，可不给 */
  readonly platformId?: string;
}

export interface IntegrationClientsOptions {
  readonly appEnv: AppEnv;
  /** 显式配置的全局客户端模式（AppConfig.clientModes） */
  readonly clientModes?: Readonly<Record<string, AdapterMode>>;
  /** 登记的客户端；默认 registry.ts 的清单，测试可以换成自己的 */
  readonly definitions?: readonly AnyClientDefinition[];
  /** 发信白名单（AppConfig.mailSend）；不传时取 core 的 defaultMailSendPolicy（与没配置环境变量时一致） */
  readonly mailSend?: MailSendPolicy;
  /** 写操作守卫（AppConfig.writeGuard）；不传时取 core 的 defaultWriteGuardPolicy（与没配置环境变量时一致） */
  readonly writeGuard?: WriteGuardPolicy;
  /** 钉钉企业内部应用的凭据（AppConfig.dingtalk），交给钉钉的真实现；不传为 null */
  readonly dingtalk?: DingtalkCredentials | null;
  /** Google 服务账号与 Pub/Sub（AppConfig.google），交给 Gmail 的真实现；不传为 null */
  readonly google?: GoogleCredentials | null;
  /** 真实现的调用记录写到哪里；不传不记（api、worker 传 databaseCallRecorder） */
  readonly callRecorder?: CallRecorder;
  /** Shopify 的客户端凭据（AppConfig.shopify），交给 Shopify 的真实现；不传为 null */
  readonly shopify?: ShopifyCredentials | null;
  /** SP-API 的 LWA 凭据（AppConfig.spApi），交给 SP-API 订单的真实现；不传为 null */
  readonly spApi?: SpApiCredentials | null;
  /** 订单通知队列（AppConfig.amazonSqs），交给 SQS 的真实现；不传为 null */
  readonly amazonSqs?: AmazonSqsConfig | null;
  /** 动态凭据保管（api、worker 传 databaseCredentialVault）；不传为 null */
  readonly credentialVault?: CredentialVault | null;
  /** 真实现的当前时间（凭据何时换新）；不传为系统时钟 */
  readonly clock?: Clock;
  /** 运维群的钉钉机器人（AppConfig.dingtalkRobot），交给群机器人的真实现；不传为 null */
  readonly dingtalkRobot?: DingtalkRobotConfig | null;
  /** 积加（AppConfig.jijia），交给积加的真实现；不传为 null */
  readonly jijia?: JijiaConfig | null;
  /** 17TRACK（AppConfig.track17），交给 17TRACK 的真实现；不传为 null */
  readonly track17?: Track17Config | null;
  /** 模型网关 NewAPI（AppConfig.newApi），交给模型客户端的真实现；不传为 null */
  readonly newApi?: NewApiCredentials | null;
  /** 本进程的模型渠道限速（按进程份额，model-rate-limit.ts）；不传不限（测试） */
  readonly modelRateLimiter?: ModelRateLimiter;
}

export class IntegrationClients {
  readonly #appEnv: AppEnv;
  readonly #production: boolean;
  readonly #definitions: ReadonlySet<AnyClientDefinition>;
  readonly #modes: Readonly<Record<string, AdapterMode>>;
  readonly #fakes = new Map<AnyClientDefinition, FakeClient<unknown>>();
  /** 全局客户端的真实现：一个进程只建一次 */
  readonly #globals = new Map<AnyClientDefinition, unknown>();
  readonly #dingtalk: DingtalkCredentials | null;
  readonly #google: GoogleCredentials | null;
  readonly #callRecorder: CallRecorder;
  readonly #shopify: ShopifyCredentials | null;
  readonly #spApi: SpApiCredentials | null;
  readonly #amazonSqs: AmazonSqsConfig | null;
  readonly #credentialVault: CredentialVault | null;
  readonly #clock: Clock;
  readonly #dingtalkRobot: DingtalkRobotConfig | null;
  readonly #jijia: JijiaConfig | null;
  readonly #track17: Track17Config | null;
  readonly #newApi: NewApiCredentials | null;
  /** 本进程的模型渠道限速（网关每次调用前取额度）；没配置为不限 */
  readonly modelRateLimiter: ModelRateLimiter;
  /** 发信白名单守卫，经 RealClientContext 交给真实现 */
  readonly mailRecipientGuard: MailRecipientGuard;
  /** 写操作守卫，经 RealClientContext 交给真实现（出站 HTTP 工厂执行） */
  readonly writeGuard: WriteGuard;

  /**
   * 动态凭据保管（没有主密钥为 null）：P18 保存店铺时经它加密存 163 企业邮箱的客户端授权码（待办 35，只写不读，明文只有 IMAP 的真实现读）
   */
  get credentialVault(): CredentialVault | null {
    return this.#credentialVault;
  }

  constructor(options: IntegrationClientsOptions) {
    this.#appEnv = options.appEnv;
    this.#production = options.appEnv === 'production';
    this.mailRecipientGuard = new MailRecipientGuard(
      options.mailSend ?? defaultMailSendPolicy(options.appEnv),
    );
    this.writeGuard = new WriteGuard(options.writeGuard ?? defaultWriteGuardPolicy(options.appEnv));
    this.#definitions = new Set(options.definitions ?? clientDefinitions);
    this.#modes = options.clientModes ?? {};
    this.#dingtalk = options.dingtalk ?? null;
    this.#google = options.google ?? null;
    this.#callRecorder = options.callRecorder ?? noCallRecords;
    this.#shopify = options.shopify ?? null;
    this.#spApi = options.spApi ?? null;
    this.#amazonSqs = options.amazonSqs ?? null;
    this.#credentialVault = options.credentialVault ?? null;
    this.#clock = options.clock ?? systemClock;
    this.#dingtalkRobot = options.dingtalkRobot ?? null;
    this.#jijia = options.jijia ?? null;
    this.#track17 = options.track17 ?? null;
    this.#newApi = options.newApi ?? null;
    this.modelRateLimiter = options.modelRateLimiter ?? unlimitedModelRate;
    for (const [system, mode] of Object.entries(this.#modes)) {
      const definition = [...this.#definitions].find((d) => d.system === system);
      const variable = clientModeVariable(system);
      if (!definition) {
        throw new Error(`${variable}：没有登记这个外部客户端，检查系统名是否写错`);
      }
      if (definition.scope === 'store') {
        throw new Error(`${variable}：${system} 是店铺级客户端，按店铺配置选择，不用环境变量`);
      }
      // loadConfig 已在启动时拒绝；直接构造（测试、脚本）时这里再挡一次
      if (this.#production && mode === 'fake') {
        throw new FakeNotAllowedError(`${variable}：生产环境不允许使用 Fake`);
      }
    }
  }

  /** 取某店铺的店铺级客户端：按店铺配置给真实现或 Fake */
  forStore<C>(definition: ClientDefinition<C>, store: StoreClientSelection): C {
    this.#assertRegistered(definition);
    if (definition.scope !== 'store') {
      throw new Error(`${definition.system} 是全局客户端，用 global() 取`);
    }
    if (store.adapterMode === 'fake') {
      if (this.#production) {
        throw new FakeNotAllowedError(
          `生产环境不允许使用 Fake：${definition.system}（店铺 ${store.id ?? '未保存'}）`,
        );
      }
      return this.fake(definition).client(store.id ?? undefined);
    }
    return definition.createReal(this.#realContext(store));
  }

  #realContext(store?: StoreClientSelection): RealClientContext {
    return {
      ...(store?.id ? { storeId: store.id } : {}),
      ...(store?.platformId === undefined ? {} : { storePlatformId: store.platformId }),
      mailRecipientGuard: this.mailRecipientGuard,
      writeGuard: this.writeGuard,
      dingtalk: this.#dingtalk,
      google: this.#google,
      callRecorder: this.#callRecorder,
      shopify: this.#shopify,
      spApi: this.#spApi,
      amazonSqs: this.#amazonSqs,
      credentialVault: this.#credentialVault,
      clock: this.#clock,
      dingtalkRobot: this.#dingtalkRobot,
      jijia: this.#jijia,
      track17: this.#track17,
      newApi: this.#newApi,
    };
  }

  /** 取全局客户端：按 CLIENT_MODE_<系统> 给真实现或 Fake；真实现一个进程只建一次 */
  global<C>(definition: ClientDefinition<C>): C {
    this.#assertRegistered(definition);
    if (definition.scope !== 'global') {
      throw new Error(`${definition.system} 是店铺级客户端，用 forStore() 按店铺取`);
    }
    if (this.globalMode(definition.system) === 'fake') return this.fake(definition).client();
    const key = definition as unknown as AnyClientDefinition;
    if (!this.#globals.has(key)) this.#globals.set(key, definition.createReal(this.#realContext()));
    return this.#globals.get(key) as C;
  }

  /**
   * 积加、17TRACK 能不能用（P18 卡，待办 23）：接 Fake 的算能用；真实现看运行配置有没有凭据（JIJIA_*、TRACK17_API_KEY），
   * 没有为未连接——周期轮询这时也不调用、不记连接状态
   */
  configured(system: 'jijia' | 'track17'): boolean {
    if (this.globalMode(system) === 'fake') return true;
    return system === 'jijia' ? this.#jijia !== null : this.#track17 !== null;
  }

  /**
   * 全局客户端按 CLIENT_MODE_<系统> 选择的实现（不设时非生产为 Fake、生产为真实现）。P18 的钉钉卡据此标「模拟数据」；
   * 只读配置、不建客户端，所以不要求已登记（钉钉客户端随 05 号待办登记）。
   */
  globalMode(system: string): AdapterMode {
    return this.#modes[system] ?? defaultClientMode(this.#appEnv);
  }

  /** 本进程里该客户端的 Fake 实例（测试与开发环境往里放数据、注入故障）；生产环境拒绝 */
  fake<C, F extends FakeClient<C>>(definition: ClientDefinition<C, F>): F {
    if (this.#production) {
      throw new FakeNotAllowedError(`生产环境不允许使用 Fake：${definition.system}`);
    }
    this.#assertRegistered(definition);
    const key = definition as unknown as AnyClientDefinition;
    let fake = this.#fakes.get(key);
    if (!fake) {
      fake = definition.createFake({ fake: (other) => this.fake(other), clock: this.#clock });
      this.#fakes.set(key, fake);
    }
    return fake as F;
  }

  /**
   * 让登记的 Fake 从示例数据夹具装入数据（有 replay 方法的才装），返回回放了哪些外部系统；生产环境拒绝。
   * 非生产环境的进程启动时由 createIntegrationClients 调用。
   */
  replayFixtures(fixture: DemoFixture): string[] {
    if (this.#production) {
      throw new FakeNotAllowedError('生产环境不允许使用 Fake，不能回放示例数据');
    }
    const replayed: string[] = [];
    for (const definition of this.#definitions) {
      const fake = this.fake(definition);
      if (fake.replay) {
        fake.replay(fixture);
        replayed.push(definition.system);
      }
    }
    return replayed;
  }

  /** 把已创建的 Fake 全部重置到初始状态 */
  resetFakes(): void {
    for (const fake of this.#fakes.values()) {
      fake.reset();
    }
  }

  /**
   * 这个外部客户端在本进程登记了没有。组装根按它决定装不装只对某个客户端的配置（如 Fake 模型的默认应答）：
   * 测试工具可以只登记几个示范客户端
   */
  registered(definition: ClientDefinition<unknown, FakeClient<unknown>>): boolean {
    return this.#definitions.has(definition);
  }

  #assertRegistered(definition: ClientDefinition<unknown, FakeClient<unknown>>): void {
    if (!this.registered(definition)) {
      throw new Error(`外部客户端未登记：${definition.system}（在 integration/registry.ts 登记）`);
    }
  }
}

/**
 * 按运行配置组装本进程的外部客户端（api、worker 入口用）。非生产环境同时让 Fake 从示例数据夹具回放；
 * 生产环境不回放，也不解析夹具。options 只给测试用：换登记清单与夹具。
 */
export function createIntegrationClients(
  config: Pick<
    AppConfig,
    | 'appEnv'
    | 'clientModes'
    | 'mailSend'
    | 'writeGuard'
    | 'dingtalk'
    | 'google'
    | 'shopify'
    | 'spApi'
    | 'amazonSqs'
    | 'dingtalkRobot'
    | 'jijia'
    | 'track17'
  > &
    Partial<Pick<AppConfig, 'newApi' | 'modelRate'>>,
  options: {
    definitions?: readonly AnyClientDefinition[];
    fixture?: () => DemoFixture;
    callRecorder?: CallRecorder;
    credentialVault?: CredentialVault | null;
    clock?: Clock;
    /** 本进程是 api 还是 worker：模型渠道限速按进程份额（不传不限，脚本与测试） */
    process?: ModelRateProcess;
  } = {},
): IntegrationClients {
  const clients = new IntegrationClients({
    appEnv: config.appEnv,
    clientModes: config.clientModes,
    mailSend: config.mailSend,
    writeGuard: config.writeGuard,
    dingtalk: config.dingtalk,
    google: config.google,
    shopify: config.shopify,
    spApi: config.spApi,
    amazonSqs: config.amazonSqs,
    dingtalkRobot: config.dingtalkRobot,
    jijia: config.jijia,
    track17: config.track17,
    newApi: config.newApi ?? null,
    ...(options.process && config.modelRate
      ? { modelRateLimiter: createModelRateLimiter(config.modelRate, options.process) }
      : {}),
    definitions: options.definitions,
    callRecorder: options.callRecorder,
    credentialVault: options.credentialVault,
    clock: options.clock,
  });
  if (config.appEnv !== 'production') {
    clients.replayFixtures((options.fixture ?? getDemoFixture)());
  }
  return clients;
}
