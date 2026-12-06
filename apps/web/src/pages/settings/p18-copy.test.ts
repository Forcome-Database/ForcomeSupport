import { readFileSync } from 'node:fs';
import {
  connectionStatuses,
  connectionStatusLabels,
  imapServerErrors,
  mailboxError,
  mailboxTestMessages,
  mailProviderLabels,
  qiyeMailboxMessages,
  QIYE_CARD_GUIDE,
  QIYE_GUIDE,
  QIYE_IMAP_DEFAULTS,
  QIYE_SMTP_DEFAULTS,
  QIYE_SMTP_GUIDE,
  platformLabels,
  platformTerms,
  storeInputErrors,
  storeSaveMessages,
  type Platform,
} from '@forcome/contracts';
import { describe, expect, it } from 'vitest';
import { pages } from '@/lib/pages';
import {
  AMAZON_ISSUE_LINES,
  CARD_LINES,
  CHANNEL_CARDS,
  CHANNEL_SECTION,
  CONFIG_LAYERS,
  CONNECTION_TEST,
  DINGTALK_ISSUE_LINES,
  DRAWER,
  GMAIL_ISSUE_LINES,
  EMPTY_STORES,
  SHOPIFY_ISSUE_LINES,
  LAST_SYNC,
  LEAVE,
  MAILBOX_ROWS,
  MENU_NOTE,
  MENU_TITLE,
  NOT_AUTHORIZED,
  ORDER_BACKFILL_LINE,
  ORDER_QUEUE_LINE,
  PAGE_DESCRIPTION,
  PAGE_TITLE,
  QIYE_ISSUE_LINES,
  JIJIA_ISSUE_LINES,
  RULE_CARD_STATE,
  RULE_ROUTE,
  SAVE_RESULT,
  SIMULATED,
  STORE_SECTION,
  STORE_TABLE,
  TRACK17_ISSUE_LINES,
  WRITE_SCOPE_LINE,
  YICANG_CARD,
} from './p18-copy';
import { emptyStoreForm } from './store-form';

/*
 * P18 的界面文案与原型逐字一致（CLAUDE.md「文案逐字照原型」，ADR 0007 修订）：直接读原型生成物——第一期参照页
 * P18_Settings、状态板 StatesAdmin（K8 及其补充小样、K20）、全局状态 GlobalStates（G8）。原型改了文案而代码没跟上、
 * 或反过来，都会失败。原型由 design/spec 下的脚本生成（README「修改与重建」），改原型后要重新生成再跑这里。
 * 示例数据：4 个店铺（亚马逊、Shopify 各 2 个，各一个进线邮箱），渠道卡的「最近同步 10:12」。
 */

const read = (path: string) =>
  readFileSync(new URL(`../../../../../${path}`, import.meta.url), 'utf8');
const P18 = read('design/spec/phase1/P18_Settings.dc.html');
const STATES_ADMIN = read('design/StatesAdmin.dc.html');
const GLOBAL_STATES = read('design/GlobalStates.dc.html');
const SETTINGS = read('design/Settings.dc.html');
const SETTINGS_RULES = read('design/SettingsRules.dc.html');
/** 生成 StatesAdmin 的脚本：没有画成小样的分支（K8 完整版的「测试中」）从这里核对 */
const BUILD_STATES_ADMIN = read('design/spec/pages/build_states_admin.py');
/** PRD 正文（原型没画的写法以它为准：Shopify 卡与横幅完整版的去向句） */
const PRD = read('design/spec/prd_c.md');

/** 原型里有这段文字；先确认要核对的文字不是空的（空串处处都「包含」，会让核对空过） */
function expectIn(html: string, text: string | null | undefined) {
  expect(text, '要核对的文案为空').toBeTruthy();
  expect(html.includes(text ?? ''), `原型里没有「${text}」`).toBe(true);
}

/** 原型里有这段界面文字，且是一个元素的完整文本（不是更长一句话的一部分） */
function expectText(html: string, text: string) {
  expectIn(html, `>${text}<`);
}

describe('expectIn 本身', () => {
  it('要核对的文案为空时失败，不会空过', () => {
    expect(() => expectIn(P18, '')).toThrow(/要核对的文案为空/);
    expect(() => expectIn(P18, null)).toThrow(/要核对的文案为空/);
    expect(() => expectIn(P18, '原型里不会有这句话')).toThrow(/原型里没有/);
  });
});

describe('P18 第一期参照页', () => {
  it('页头、设置菜单、两个区块的小标题与 ⓘ 短标题、「新增店铺」逐字一致', () => {
    expectText(P18, PAGE_TITLE);
    // 页头说明换成原型 Settings 的完整版（待办 17）
    expectIn(SETTINGS, PAGE_DESCRIPTION);
    expectText(P18, MENU_TITLE);
    expectText(P18, pages.settingsChannels.label);
    expectText(P18, pages.settingsTeam.label);
    // 菜单底注第二期起按角色写「带锁的项由…维护」（待办 05 换掉第一阶段的「只开放这两项设置」，核对 Settings、SettingsRules）
    expectIn(SETTINGS, MENU_NOTE('客服主管'));
    expectIn(SETTINGS_RULES, MENU_NOTE('管理员'));
    expectText(P18, CHANNEL_SECTION.label);
    expectText(P18, CHANNEL_SECTION.ruleLabel);
    expectText(P18, STORE_SECTION.label);
    expectText(P18, STORE_SECTION.count(4));
    expectText(P18, STORE_SECTION.ruleLabel);
    expectIn(P18, STORE_SECTION.create);
  });

  it('店铺表的「配置取值层级」ⓘ 与「覆盖项」（合并期待办 12，核对当期 Settings 画板）', () => {
    expectText(SETTINGS, STORE_SECTION.layersLabel);
    expectIn(SETTINGS, `title="${CONFIG_LAYERS}"`);
    expectIn(SETTINGS, '>模板 1<');
  });

  it('ⓘ 的全文：「卡片状态按店铺计算」（完整版，含积加、17TRACK 的阈值）与第一阶段的「进线识别」（10-05 确认，与 D-26 一致）', () => {
    expectIn(SETTINGS, `title="${RULE_CARD_STATE}"`);
    expectIn(STATES_ADMIN, `title="${RULE_CARD_STATE}"`);
    expectIn(P18, `title="${RULE_ROUTE}"`);
  });

  it('渠道卡：卡名、按示例数据写的说明行（亚马逊、Shopify 为完整版；Gmail 3 个、163 企业邮箱 1 个邮箱，D-28）、最近同步、已连接', () => {
    // 卡名照完整版 Settings（积加 ERP 卡随第 23 张，第一期参照页没有）
    for (const card of Object.values(CHANNEL_CARDS)) expectText(SETTINGS, card.name);
    for (const kind of ['amazon', 'shopify'] as const) {
      expectText(SETTINGS, CHANNEL_CARDS[kind].stores(2));
      expectText(SETTINGS, CHANNEL_CARDS[kind].sync);
    }
    expectText(P18, CHANNEL_CARDS.gmail.mailboxes(1, 2));
    expectText(P18, CHANNEL_CARDS.qiye163.mailboxes(1, 0));
    // Gmail 与 163 企业邮箱卡怎么收发：发信上线后的完整版（原型 Settings，合并期待办 09）
    expectText(SETTINGS, CARD_LINES.gmailSync);
    expectText(SETTINGS, CARD_LINES.qiyeSync);
    expectIn(P18, LAST_SYNC('10:12'));
    expectIn(P18, LAST_SYNC('10:17'));
    expectIn(P18, connectionStatusLabels.connected);
  });

  it('积加 ERP 卡与易仓海外仓虚线卡（待办 23，原型 Settings；去掉第一阶段的「第二阶段接入」卡）', () => {
    for (const line of CHANNEL_CARDS.jijia.lines) expectText(SETTINGS, line);
    expectIn(SETTINGS, LAST_SYNC('10:16'));
    expectText(SETTINGS, YICANG_CARD.name);
    expectText(SETTINGS, YICANG_CARD.subtitle(LAST_SYNC('10:16')));
    expectText(SETTINGS, YICANG_CARD.badge);
    expectText(SETTINGS, YICANG_CARD.description);
    expect(SETTINGS.includes('>第二阶段接入<')).toBe(false);
  });

  it('Shopify 卡「写权限 write_orders」行（原型 write_scope_line()；没授权的写法原型没画，照 PRD P18 正文）', () => {
    expectText(SETTINGS, WRITE_SCOPE_LINE.label);
    expectIn(SETTINGS, `${WRITE_SCOPE_LINE.authorized(2)}<`);
    expectIn(PRD, `有店铺没授权写「${WRITE_SCOPE_LINE.unauthorized(['forcome.mx'])}」（黄）`);
  });

  it('店铺表：表头、渠道标识、默认站点悬停、站点分隔、邮箱与平台标识的小字、状态列连接名、行尾「编辑」', () => {
    // 「覆盖项（只读）」列随合并期待办 12 加，核对当期 Settings 画板
    const { overrides, ...phase1Columns } = STORE_TABLE.columns;
    for (const column of Object.values(phase1Columns)) expectText(P18, column);
    expectText(SETTINGS, overrides);
    for (const platform of ['amazon', 'shopify'] satisfies Platform[]) {
      expectText(P18, platformLabels[platform]);
      expectIn(P18, platformTerms[platform].platformId);
    }
    // 进线邮箱下一行写用途与服务商；状态列连接名按服务商（D-28）
    expectText(
      P18,
      STORE_TABLE.mailboxUsage(platformTerms.amazon.mailbox, mailProviderLabels.gmail),
    );
    expectText(
      P18,
      STORE_TABLE.mailboxUsage(platformTerms.amazon.mailbox, mailProviderLabels.qiye163),
    );
    expectText(
      P18,
      STORE_TABLE.mailboxUsage(platformTerms.shopify.mailbox, mailProviderLabels.gmail),
    );
    for (const [provider, platform] of [
      ['gmail', 'amazon'],
      ['qiye163', 'amazon'],
      ['gmail', 'shopify'],
    ] as const) {
      expectText(
        P18,
        [mailProviderLabels[provider], platformTerms[platform].ordersApi].join(
          STORE_TABLE.separator,
        ),
      );
    }
    expectIn(P18, `title="${STORE_TABLE.defaultSiteTitle('US')}"`);
    expectIn(P18, `</span>${STORE_TABLE.separator}<span`);
    expectText(P18, STORE_TABLE.edit);
  });
});

describe('K8 新增店铺抽屉与补充小样', () => {
  it('抽屉的标题、说明、字段名、提示、占位、数据来源与底部按钮逐字一致', () => {
    for (const text of [
      DRAWER.createTitle,
      DRAWER.editTitle,
      DRAWER.description,
      DRAWER.defaultSiteHint,
      DRAWER.mailboxHint,
      DRAWER.dataSourceBadge,
      DRAWER.dataSourceOptions.real,
      DRAWER.dataSourceOptions.fake,
      DRAWER.dataSourceNote,
      DRAWER.signatureHint,
      ...Object.values(DRAWER.labels),
    ]) {
      expectIn(STATES_ADMIN, text);
    }
    expectText(STATES_ADMIN, DRAWER.placeholder);
    expectText(STATES_ADMIN, DRAWER.cancel);
    expectText(STATES_ADMIN, DRAWER.save);
  });

  it('非生产环境新建店铺的数据来源默认「模拟数据」（原型 K8 选中模拟数据）', () => {
    expectIn(
      STATES_ADMIN,
      `border: 5px solid #4f46e5; flex-shrink: 0;"></div>${DRAWER.dataSourceOptions.fake}`,
    );
    expect(emptyStoreForm().adapterMode).toBe('fake');
  });

  it('两种平台的平台标识字段名、占位与为空时的报错逐字一致', () => {
    for (const platform of ['amazon', 'shopify'] satisfies Platform[]) {
      const terms = platformTerms[platform];
      expectIn(STATES_ADMIN, terms.platformIdField);
      expectIn(STATES_ADMIN, terms.platformIdPlaceholder);
      expectIn(STATES_ADMIN, terms.platformIdMissing);
    }
  });

  it('表单校验与接口的报错逐字一致：必填项、邮箱格式与重复、店铺名重复、邮箱被占用', () => {
    const empty = storeInputErrors({
      name: '',
      platform: null,
      sites: [],
      defaultSite: null,
      mailboxes: [],
      platformId: '',
    });
    expect(Object.keys(empty)).toHaveLength(6);
    for (const message of Object.values(empty)) expectIn(STATES_ADMIN, message);
    expectIn(STATES_ADMIN, mailboxError('info@forcome', []));
    expectIn(STATES_ADMIN, mailboxError('ventas@forcome.mx', ['ventas@forcome.mx']));
    expectIn(STATES_ADMIN, storeSaveMessages.duplicateName);
    expectIn(STATES_ADMIN, storeSaveMessages.mailboxTaken('support@forcome.mx', 'forcome.mx'));
  });

  it('保存结果浮层、店铺表为空与新增时的未保存离开逐字一致', () => {
    expectIn(STATES_ADMIN, SAVE_RESULT.savedTitle);
    expectIn(STATES_ADMIN, SAVE_RESULT.savedDescription('forcome.mx', '刘洋', '10:24'));
    expectIn(STATES_ADMIN, `${SAVE_RESULT.failedAction}失败：`);
    expectIn(STATES_ADMIN, SAVE_RESULT.failedDescription);
    expectIn(STATES_ADMIN, EMPTY_STORES.title);
    expectIn(STATES_ADMIN, EMPTY_STORES.description);
    expectIn(STATES_ADMIN, LEAVE.create);
  });
});

describe('K8 补充小样：进线邮箱逐行登记与 163 企业邮箱的行（D-28，待办 34）', () => {
  it('每行地址 + 服务商，末尾「添加进线邮箱」；163 企业邮箱的行（K8 完整版，合并期待办 09）：授权码、提示、已保存与重新填写、IMAP 与 SMTP 服务器与端口的默认值、SMTP 怎么推出', () => {
    expectText(STATES_ADMIN, MAILBOX_ROWS.providers.gmail);
    expectText(STATES_ADMIN, MAILBOX_ROWS.providers.qiye163);
    expectIn(STATES_ADMIN, `>${MAILBOX_ROWS.add}<`);
    for (const text of [
      MAILBOX_ROWS.authCode,
      MAILBOX_ROWS.authCodePlaceholder,
      MAILBOX_ROWS.authCodeHint,
      MAILBOX_ROWS.saved,
      MAILBOX_ROWS.refill,
      MAILBOX_ROWS.imapHost,
      QIYE_IMAP_DEFAULTS.host,
      String(QIYE_IMAP_DEFAULTS.port),
      QIYE_SMTP_DEFAULTS.host,
      String(QIYE_SMTP_DEFAULTS.port),
      MAILBOX_ROWS.smtpDerived,
      MAILBOX_ROWS.testIdle,
    ]) {
      expectIn(STATES_ADMIN, `>${text}<`);
    }
    expectIn(STATES_ADMIN, `>${MAILBOX_ROWS.imapPort}<span`);
    expectIn(STATES_ADMIN, `>${MAILBOX_ROWS.smtpHost}<span`);
    expectIn(STATES_ADMIN, `>${MAILBOX_ROWS.smtpPort}<span`);
    expectIn(STATES_ADMIN, `</svg>${MAILBOX_ROWS.testing}<`);
    expectIn(STATES_ADMIN, `>${MAILBOX_ROWS.test}<`);
    // 完整版「测试中」的写法原型没有画出来的小样，取生成它的脚本（mb_row 的 smtp 分支）
    expectIn(BUILD_STATES_ADMIN, `'${MAILBOX_ROWS.testingNote}' if qiye.get('smtp')`);
  });

  it('授权码必填的报错照原型；服务器为空与端口不对原型没画，按 PRD P18「校验」写', () => {
    expectText(STATES_ADMIN, qiyeMailboxMessages.authCodeMissing);
    expect(imapServerErrors({ imapHost: '', imapPort: '0' })).toEqual({
      imapHost: qiyeMailboxMessages.imapHostMissing,
      imapPort: qiyeMailboxMessages.imapPortInvalid,
    });
  });

  it('按行测试连接的两行结果（K8 完整版，合并期待办 09）：有小样的逐字照原型，没有小样的照第一期 IMAP 那句、带上协议名（协调者 2026-12-05）', () => {
    const { imap, smtp } = mailboxTestMessages;
    // 原型 QIYE_ROW_TESTS_FULL 画出来的四句
    expectText(STATES_ADMIN, imap.ok);
    expectText(STATES_ADMIN, smtp.ok);
    expectText(STATES_ADMIN, smtp.authFailed);
    expectText(STATES_ADMIN, smtp.unreachable(QIYE_SMTP_DEFAULTS.host, QIYE_SMTP_DEFAULTS.port));
    // IMAP 一侧照第一期的 QIYE_ROW_TESTS：登录失败、登录被拒前面加协议名，连不上与找不到「已发送」原样（本来就写明 IMAP 或只有 IMAP 有）
    expectText(STATES_ADMIN, imap.authFailed.replace(/^IMAP /, ''));
    expect(imap.authFailed).toBe(`IMAP 登录失败：${QIYE_GUIDE}`);
    expectText(STATES_ADMIN, imap.loginDeniedIp.replace(/^IMAP /, ''));
    expectText(STATES_ADMIN, imap.unreachable(QIYE_IMAP_DEFAULTS.host, QIYE_IMAP_DEFAULTS.port));
    expectText(STATES_ADMIN, imap.noSentFolder);
    // SMTP 登录被拒没有小样：照 IMAP 那句只换协议名
    expect(smtp.loginDeniedIp).toBe(imap.loginDeniedIp.replace(/^IMAP /, 'SMTP '));
  });
});

describe('K20 第一阶段渠道卡与 G8', () => {
  it('四种连接状态、模拟数据标签、未连接的副标题、钉钉卡第一阶段已连接的说明行逐字一致', () => {
    for (const status of connectionStatuses) {
      expectText(STATES_ADMIN, connectionStatusLabels[status]);
    }
    expectText(STATES_ADMIN, SIMULATED);
    expectIn(STATES_ADMIN, NOT_AUTHORIZED);
    for (const line of CARD_LINES.dingtalk) expectIn(STATES_ADMIN, line);
  });

  it('编辑时的未保存离开照 G8 的写法（「有 N 项未保存的修改。放弃后恢复为上次保存的值。」）', () => {
    expectIn(GLOBAL_STATES, LEAVE.edit(3).replace('「编辑店铺」', '「规则与阈值」'));
  });
});

describe('K20 补充小样：卡片的异常写法与「测试连接」（待办 09）', () => {
  it('Gmail 卡同步延迟与连接异常：每个邮箱一行、来信暂存、「重新检测」（Q2、Q3 用户确认）', () => {
    expectText(STATES_ADMIN, GMAIL_ISSUE_LINES.delayed('support@forcome.mx', '10:05'));
    expectText(STATES_ADMIN, GMAIL_ISSUE_LINES.failed('support@forcome.mx', '10:05', 3));
    expectText(STATES_ADMIN, GMAIL_ISSUE_LINES.held);
    // K7 完整版：回复的去向（合并期待办 09）
    expectText(STATES_ADMIN, GMAIL_ISSUE_LINES.sendQueue);
    expectText(STATES_ADMIN, GMAIL_ISSUE_LINES.recheck);
    // 几个邮箱同时异常、另有一个延迟（E2、E3 协调者决定）：次数为实际的连续失败次数
    expectText(STATES_ADMIN, GMAIL_ISSUE_LINES.failed('amz-direct@forcome.com', '10:12', 3));
    expectText(STATES_ADMIN, GMAIL_ISSUE_LINES.failed('support@forcome.mx', '10:05', 5));
    expectText(STATES_ADMIN, GMAIL_ISSUE_LINES.delayed('support@forcome.com', '10:06'));
  });

  it('钉钉卡同步延迟与连接异常（Q6 用户确认；从没同步成功过为 E4 协调者决定）', () => {
    expectText(STATES_ADMIN, DINGTALK_ISSUE_LINES.delayed('08:00'));
    expectText(STATES_ADMIN, DINGTALK_ISSUE_LINES.failed('08:00'));
    expectText(STATES_ADMIN, DINGTALK_ISSUE_LINES.failed(null));
    expectText(STATES_ADMIN, DINGTALK_ISSUE_LINES.note);
    expectText(STATES_ADMIN, DINGTALK_ISSUE_LINES.tail);
  });

  it('「测试连接」按钮与结果浮层（Q4 用户确认）', () => {
    expectText(P18, CONNECTION_TEST.button);
    expectText(STATES_ADMIN, CONNECTION_TEST.okTitle);
    expectText(STATES_ADMIN, CONNECTION_TEST.ok.gmail(3));
    expectText(STATES_ADMIN, CONNECTION_TEST.ok.dingtalk);
    expectText(STATES_ADMIN, `${CONNECTION_TEST.failedAction}失败：support@forcome.mx 无法访问`);
    expectText(STATES_ADMIN, `${CONNECTION_TEST.failedAction}失败：钉钉通讯录无法访问`);
    expectText(STATES_ADMIN, CONNECTION_TEST.failedDescription.gmail);
    expectText(STATES_ADMIN, CONNECTION_TEST.failedDescription.dingtalk);
  });
});

describe('K20 补充小样：163 企业邮箱卡（D-28，待办 34，写法同 Gmail 卡、恢复指引按服务商）', () => {
  it('同步延迟与连接异常：每个邮箱一行、来信暂存与回复去向、「重新检测」；异常行的恢复指引为 K7 完整版（带 SMTP）', () => {
    expectText(STATES_ADMIN, QIYE_ISSUE_LINES.delayed('amz-auto@forcome.com', '10:05'));
    expectText(STATES_ADMIN, QIYE_ISSUE_LINES.failed('amz-auto@forcome.com', '10:05', 3));
    expect(QIYE_ISSUE_LINES.failed('amz-auto@forcome.com', '10:05', 3)).toContain(QIYE_CARD_GUIDE);
    expectText(STATES_ADMIN, QIYE_ISSUE_LINES.held);
    expectText(STATES_ADMIN, QIYE_ISSUE_LINES.sendQueue);
    expectText(STATES_ADMIN, CHANNEL_CARDS.qiye163.mailboxes(1, 0));
  });

  it('只有发信异常（K7 补充小样，协调者 2026-12-05）：异常行写「发信失败」接 K8 按行测试 SMTP 一行的指引，再写回复进待发队列', () => {
    const line = QIYE_ISSUE_LINES.sendFailed('amz-auto@forcome.com', '10:05', 3);
    expectText(STATES_ADMIN, line);
    expect(line).toBe(`amz-auto@forcome.com 发信失败（10:05 起连续 3 次）：${QIYE_SMTP_GUIDE}`);
    expectText(STATES_ADMIN, QIYE_ISSUE_LINES.sendQueue);
  });

  it('Gmail 只有发信异常：同一写法，指引用 Gmail 现有的那句（原型只画了 163，照 PRD P18 渠道卡细则）', () => {
    expectIn(PRD, `Gmail「${GMAIL_ISSUE_LINES.sendFailed('support@forcome.mx', '10:05', 3)}」`);
  });

  it('「测试连接」的结果浮层', () => {
    expectText(STATES_ADMIN, CONNECTION_TEST.ok.qiye163(1));
    expectText(STATES_ADMIN, `${CONNECTION_TEST.failedAction}失败：amz-auto@forcome.com 无法访问`);
    expectText(STATES_ADMIN, CONNECTION_TEST.failedDescription.qiye163);
    expect(CONNECTION_TEST.failedDescription.qiye163).toBe(QIYE_GUIDE);
  });
});

describe('Shopify 卡（待办 11 套用 Gmail 的写法、按店铺；完整版合并期第 7 片）', () => {
  it('同步延迟与连接异常：每个店铺一行、去向、「重新检测」', () => {
    expectText(STATES_ADMIN, SHOPIFY_ISSUE_LINES.delayed('forcome.mx', '10:05'));
    expectText(STATES_ADMIN, SHOPIFY_ISSUE_LINES.failed('forcome.mx', '10:05', 3));
    expectText(STATES_ADMIN, CHANNEL_CARDS.shopify.stores(2));
    expectText(STATES_ADMIN, CHANNEL_CARDS.shopify.sync);
  });

  it('去向（原型没画 Shopify）：照 PRD P18 正文「Shopify 同亚马逊，排队的动作写『已批准的退款、改地址、取消排队』」', () => {
    expectIn(PRD, 'Shopify 同亚马逊，排队的动作写「已批准的退款、改地址、取消排队」');
    expect(SHOPIFY_ISSUE_LINES.held).toBe(
      AMAZON_ISSUE_LINES.held.replace('已批准的退款、取消排队', '已批准的退款、改地址、取消排队'),
    );
  });

  it('「测试连接」的结果浮层', () => {
    expectText(STATES_ADMIN, CONNECTION_TEST.ok.shopify(2));
    expectText(STATES_ADMIN, `${CONNECTION_TEST.failedAction}失败：forcome.mx 无法访问`);
    expectText(STATES_ADMIN, CONNECTION_TEST.failedDescription.shopify);
  });
});

describe('积加 ERP 卡的异常写法与「测试连接」（待办 23）', () => {
  it('连接异常：一行原因与恢复指引、一行去向（原型 Settings 的 jijia_card(err=True) 画在 K7 与 G4）', () => {
    expectText(STATES_ADMIN, JIJIA_ISSUE_LINES.failed('10:05', 3));
    expectText(STATES_ADMIN, JIJIA_ISSUE_LINES.held);
    expectIn(PRD, `积加写「${JIJIA_ISSUE_LINES.failed('10:05', 3)}」「${JIJIA_ISSUE_LINES.held}」`);
  });

  it('「测试连接」的结果浮层与 Shopify 没授权 write_orders 的浮层（原型没画，照 PRD P18「操作」）', () => {
    expectIn(
      PRD,
      `成功浮层「${CONNECTION_TEST.okTitle}」+「${CONNECTION_TEST.ok.jijia}」/「17TRACK`,
    );
    expectIn(
      PRD,
      `失败浮层「${CONNECTION_TEST.failedAction}失败：积加 ERP 无法访问」+「${CONNECTION_TEST.failedDescription.jijia}」`,
    );
    expectIn(
      PRD,
      `浮层「${CONNECTION_TEST.writeUnauthorized.title(['forcome.mx'])}」+「${CONNECTION_TEST.writeUnauthorized.description}」`,
    );
  });
});

describe('17TRACK 物流轨迹卡（待办 17，原型 Settings 与 K7 的 track_card()）', () => {
  const quota = { used: 3100, total: 10_000 };

  it('已连接：卡名、一行轮询方式与本月额度（千分位）、最近同步', () => {
    expectText(SETTINGS, CHANNEL_CARDS.track17.name);
    expectText(SETTINGS, CHANNEL_CARDS.track17.line(quota));
    expectIn(SETTINGS, LAST_SYNC('10:10'));
    // 还没查到额度时只写前两段（原型没画；同一行去掉额度）
    expect(CHANNEL_CARDS.track17.line(null)).toBe('每 4 小时一轮 · 工单打开时即时查询');
  });

  it('同步延迟与连接异常：一行说明（延迟阈值 5 小时；异常写原因与恢复指引）、一行去向；延迟时照写已连接那一行（K7）', () => {
    expectText(STATES_ADMIN, TRACK17_ISSUE_LINES.delayed('04:10'));
    expectText(STATES_ADMIN, TRACK17_ISSUE_LINES.failed('10:05', 3));
    expectText(STATES_ADMIN, TRACK17_ISSUE_LINES.held);
    expectText(STATES_ADMIN, CHANNEL_CARDS.track17.line(quota));
    expectIn(
      PRD,
      `17TRACK 同步延迟写「${TRACK17_ISSUE_LINES.delayed('04:10')}」，连接异常写「${TRACK17_ISSUE_LINES.failed('10:05', 3)}」，两种都写「${TRACK17_ISSUE_LINES.held}」`,
    );
  });

  it('「测试连接」的结果浮层（原型没画，照 PRD P18「操作」）：成功带本月额度，失败写恢复指引', () => {
    expectIn(PRD, `/「${CONNECTION_TEST.ok.track17(quota)}」`);
    expectIn(
      PRD,
      `/「${CONNECTION_TEST.failedAction}失败：17TRACK 无法访问」+「${CONNECTION_TEST.failedDescription.track17}」`,
    );
  });
});

describe('亚马逊卡（待办 12 Q1、Q2、Q6、Q7 套用 Shopify 的写法、按店铺；完整版照 K7，合并期第 7 片）', () => {
  it('同步延迟与连接异常：每个店铺一行、去向（已批准的退款、取消排队）、「重新检测」', () => {
    expectText(STATES_ADMIN, AMAZON_ISSUE_LINES.delayed('Forcome Auto', '10:05'));
    expectText(STATES_ADMIN, AMAZON_ISSUE_LINES.failed('Forcome Auto', '10:05', 3));
    expectText(STATES_ADMIN, AMAZON_ISSUE_LINES.held);
    expectText(STATES_ADMIN, CHANNEL_CARDS.amazon.stores(2));
    expectText(STATES_ADMIN, CHANNEL_CARDS.amazon.sync);
  });

  it('订单通知队列（SQS）一行的四种写法（第一期参照页为「正常 · 积压 0」）', () => {
    expectText(P18, ORDER_QUEUE_LINE.label);
    expectIn(P18, `>${ORDER_QUEUE_LINE.normal(0)}<`);
    expectIn(STATES_ADMIN, ORDER_QUEUE_LINE.backlog(12));
    expectIn(STATES_ADMIN, `>${ORDER_QUEUE_LINE.failed}<`);
    expectIn(STATES_ADMIN, `>${ORDER_QUEUE_LINE.notConnected}<`);
  });

  it('订单回补行的四种写法（第一期参照页为亚马逊「90 天 · 已完成」、Shopify「60 天 · 未开通 read_all_orders」，待办 13）', () => {
    expectText(P18, ORDER_BACKFILL_LINE.label(90));
    expectText(P18, ORDER_BACKFILL_LINE.label(60));
    expectIn(P18, `${ORDER_BACKFILL_LINE.completed}<`);
    expectIn(P18, `>${ORDER_BACKFILL_LINE.historyLimited}<`);
    expectIn(STATES_ADMIN, `>${ORDER_BACKFILL_LINE.notStarted}<`);
    expectIn(STATES_ADMIN, `>${ORDER_BACKFILL_LINE.running(1284)}<`);
  });

  it('「测试连接」的结果浮层（店铺与订单通知队列）', () => {
    expectText(STATES_ADMIN, CONNECTION_TEST.ok.amazon(2));
    expectText(STATES_ADMIN, `${CONNECTION_TEST.failedAction}失败：Forcome Auto 无法访问`);
    expectText(STATES_ADMIN, CONNECTION_TEST.failedDescription.amazon);
    expectText(STATES_ADMIN, `${CONNECTION_TEST.failedAction}失败：订单通知队列（SQS） 无法访问`);
    expectText(STATES_ADMIN, CONNECTION_TEST.failedDescription.amazonQueue);
  });
});
