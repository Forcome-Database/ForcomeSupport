# -*- coding: utf-8 -*-
"""
把原型示例数据 design/spec/data.py 转成 JSON 夹具 packages/fixtures/data/demo.json（待办 02）。

夹具供种子数据、Fake 回放与 Playwright 共用（技术方案 6.4、ADR 0009 修订）。转换规则（第一期）：
- 工单取 launch_tickets()：第一期示例工单与补充工单共 16 张，状态按第一期数据迁移映射表换成 6.1 的状态（待回复 → 转人工 · 上线前来信，待办 02；待办 18 删流水线桩后由「流水线未接入」改为「AI 已分诊」，待办 21 删 N-C4 过渡后改为 D-36 的回放落点）；
- 台账取 p1_ledger_rows()：丢弃待确认的单，带 LEDGER_EXTRA 的登记字段；创建路径一律记「手工登记」，
  登记人取负责人（原型的 reg 字段不转换）；
- P05 时间线取 P1_OLIVER；
- 自动回复取 P1_AUTO_REPLY（I18，待办 16）：我方店铺邮箱对生产厂来信（第一期示例里唯一的生产厂工单）发出的自动回复，头字段拆成名与值；
- Fake 汇率固定为演示汇率 1 USD = 18.00 MXN、1.36 CAD，保证 $188.79 等按原型数据验收的数字可复现；
- 另带被引用的参照数据：成员（钉钉通讯录里的人）、店铺、生产厂、配件与生产厂对应、责任类型默认比例。
时间一律写成带 +08:00 的 ISO 8601（原型的时间都是北京时间）；金额写成两位小数的字符串，未填为 null。
成员与店铺的 id 用 UUIDv5 从 key 派生，重复运行结果不变，各模块的加载步骤与测试可以直接引用。
- 站内通知取 NOTIFICATIONS（G10，周敏的面板）：只转第一期的类型（11.4 阶段「一起」，按原型的图标对上通知类型），
  第二期的「新审批单」不转换；只写时:分的落在演示当天。
- Shopify 订单取 SHOPIFY_ORDERS_P1（待办 11，Fake Shopify 回放）：时间按北京时间，金额两位小数的美元，
  状态保留 Admin API 的枚举写法（PAID、FULFILLED 等）；客户邮箱写了 email 的照写，没写的为 null（由回放按客户名推出，同 Fake 来信）。
- 亚马逊订单取 AMAZON_ORDERS_P1（待办 12，Fake SP-API 回放）：时间按北京时间，金额两位小数的原币与币种，状态保留 SP-API 的枚举写法
  （SHIPPED 等），履约方写 MFN / AFN；收件地址只有非受限角色能读到的城市、州、邮编（美国站为 null）、国家；买家姓名不进夹具。
- 物流轨迹取 TRACKING_P2（待办 17，Fake 17TRACK 回放）：事件时间按北京时间、从旧到新，阶段写 17TRACK 的事件阶段（PickedUp、Delivered 等）；
  承运商预计送达写起止时刻，没有为 null。
- 知识条目取 KB、KB_BODIES、KB_INTENTS（P16，合并期待办 20）：更新时刻一律写成那天 10:00；30 天命中与状态不转换（由引用记录与有效期算出）。
- 模型取 MODEL_USES、MODEL_BREAKER_DEMO、MODEL_DRIFT_DEMO、MODEL_BACKUP_CHECK、AI_BACKLOG_DEMO（P25、P26 模型熔断卡，合并期待办 07）：
  思考写枚举（模型默认 default、关 off）、时限写秒数、失败率写 0–1 的小数、成本写两位小数的美元；备用「未配置」与嵌入、重排的「—」都为 null，
  提示词「—」为 null；熔断、实际型号与排队的时:分落在演示当天，硬规则层只有日期。
未归属店铺来信等其余数据，由需要它们的待办在这里补充转换规则。

用法（仓库根目录）：pnpm fixtures:generate；pnpm fixtures:verify 检查产物与 data.py 一致。
可直接运行：python scripts/fixtures/export_demo_fixture.py [输出路径]
"""
import json
import os
import re
import sys
import uuid

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(REPO, 'design', 'spec'))

import data as d  # noqa: E402  示例数据唯一来源

DEFAULT_OUT = os.path.join(REPO, 'packages', 'fixtures', 'data', 'demo.json')
YEAR = d.NOW[:4]
# 夹具里实体 id 的命名空间（固定值，改了会让已引用的 id 全部变化）
NAMESPACE = uuid.UUID('7a1c3e52-5b0f-4d8e-9c6a-2f4b8d1e0a93')


def entity_id(kind, key):
    return str(uuid.uuid5(NAMESPACE, '%s:%s' % (kind, key)))


def at(mmdd_hhmm):
    """'09-10 16:00' → '2026-09-10T16:00:00+08:00'；None 原样返回。"""
    if mmdd_hhmm is None:
        return None
    m = re.fullmatch(r'(\d{2})-(\d{2}) (\d{2}):(\d{2})', mmdd_hhmm)
    if not m:
        raise ValueError('无法识别的时间：%r' % mmdd_hhmm)
    return '%s-%s-%sT%s:%s:00+08:00' % ((YEAR,) + m.groups())


def date(mmdd):
    """'09-10' → '2026-09-10'；None 原样返回。"""
    if mmdd is None:
        return None
    if not re.fullmatch(r'\d{2}-\d{2}', mmdd):
        raise ValueError('无法识别的日期：%r' % mmdd)
    return '%s-%s' % (YEAR, mmdd)


def money(x):
    """金额（美元或原币）→ 两位小数字符串；None（未填）原样返回。"""
    if x is None:
        return None
    return '%.2f' % round(x + 0.0, 2)


ROLE_KEYS = {s['name']: k for k, s in d.STAFF.items()}
STORE_KEYS = {s['name']: s['id'] for s in d.STORES}


def member_key(name):
    return ROLE_KEYS[name]


def store_key(name):
    return STORE_KEYS[name]


# ---------------------------------------------------------------- 参照数据
def members():
    """钉钉通讯录里的成员（有部门的人）；生产厂负责人只作为生产厂的联系人出现，不是系统成员。"""
    out = []
    for key, s in d.STAFF.items():
        if 'dept' not in s:
            continue
        out.append({
            'id': entity_id('member', key),
            'key': key,
            'name': s['name'],
            'avatar': s['avatar'],
            'role': s['role'],
            'dept': s['dept'],
            'email': s.get('email'),
            'stores': s.get('stores'),
            'factory': s.get('factory'),
            # 最近登录（P20）：只写时:分的落在演示当天
            'lastLogin': at(s['last_login'] if len(s['last_login']) > 5 else '%s %s' % (d.NOW[5:10], s['last_login'])),
        })
    return out


def directory_newcomers():
    """钉钉通讯录里新入职、还没分配角色的人（P20「从钉钉添加」的候选，待办 06）：Fake 钉钉回放时放进通讯录。"""
    return [{
        'key': n['key'],
        'name': n['name'],
        'dept': n['dept'],
        'email': n['email'],
    } for n in d.DINGTALK_NEWCOMERS]


PROVIDERS = {'Gmail': 'gmail', d.QIYE: 'qiye163'}


def stores():
    return [{
        'id': entity_id('store', s['id']),
        'key': s['id'],
        'name': s['name'],
        'platform': s['platform'],
        'sites': list(s['sites']),
        'defaultSite': s['default_site'],
        'mailbox': s['mailbox'],
        # 进线邮箱的服务商（D-28，待办 35）：原型存显示写法「Gmail」「163 企业邮箱」，夹具转成 contracts 的取值 gmail / qiye163
        'provider': PROVIDERS[s['provider']],
        # 原型的 sid 是显示写法（亚马逊带「卖家 ID 」前缀），夹具只取标识本身；字段名由店铺表按平台另写
        'platformId': s['sid'].rsplit(' ', 1)[-1],
        # 签名（K8，合并期待办 12）：回复末尾使用，只在店铺抽屉维护
        'signature': s['signature'],
    } for s in d.STORES]


# ---------------------------------------------------------------- 回复辅助（合并期待办 12）
LANGUAGES = {'英语': 'en', '西班牙语': 'es'}
PURPOSES = {'进展回复': 'progress', '通知': 'notice'}
CHANNEL_PLATFORMS = {'全部': None, '亚马逊': 'amazon', 'Shopify': 'shopify'}
STORE_NAMES = {s['name']: s['id'] for s in d.STORES}


def assets():
    """素材库图片（K11、K14）：每一步一张图加一句文字（成对保存），图在 packages/fixtures/data/assets：第 1 步（封面）<编号>.png，
    之后的 <编号>-<第几步>.png；全部渠道、全部店铺。"""
    out = []
    for title, code, _refs, steps in d.KB_ASSETS:
        topic, keywords = d.KB_ASSET_TOPICS[code]
        out.append({
            'id': entity_id('asset', code),
            'code': code,
            'kind': 'image',
            'title': title,
            'steps': [{
                'image': '%s.png' % (code if i == 0 else '%s-%d' % (code, i + 1)),
                'text': text,
            } for i, text in enumerate(steps)],
            'topic': topic,
            'keywords': list(keywords),
        })
    return out


KNOWLEDGE_LAYERS = {'产品事实表': 'product_facts', '政策规则': 'policy', '故障排查树': 'troubleshooting', '模板与素材': 'template',
                    '沉淀问答': 'faq'}
KNOWLEDGE_CHANNELS = {'全部': [], '亚马逊': ['amazon'], '邮件': ['email']}
KNOWLEDGE_INTENTS = {'未收到与异常': 'not_received', '到货问题': 'arrival_issue', '产品故障与使用问题': 'product_issue'}


def knowledge_entries():
    """知识条目（P16，合并期待办 20）：层、标题、正文、适用店铺（店铺 key，空为全部）、语言、渠道、意图、负责人、有效期、更新日与版本。"""
    out = []
    for title, layer, store, langs, channel, owner, expires, _hits, _state in d.KB:
        body, updated, version = d.KB_BODIES[title]
        name = store.replace('（覆盖）', '')
        if name == '全部店铺':
            keys = []
        elif name == '亚马逊店铺':
            keys = [s['id'] for s in d.STORES if s['platform'] == '亚马逊']
        else:
            keys = [store_key(name)]
        out.append({
            'id': entity_id('knowledge', title),
            'layer': KNOWLEDGE_LAYERS[layer],
            'title': title,
            'body': body,
            'stores': keys,
            'languages': [{'英': 'en', '西': 'es'}[x] for x in langs.split(' · ')],
            'channels': KNOWLEDGE_CHANNELS[channel],
            'intents': [KNOWLEDGE_INTENTS[x] for x in d.KB_INTENTS.get(title, [])],
            'owner': member_key(owner),
            'validUntil': expires,
            'updatedAt': at(updated + ' 10:00'),
            'version': version,
        })
    return out


def link_whitelist():
    """链接白名单（K16）：起步的域名，全部店铺。"""
    return [{'domain': domain, 'stores': []} for domain in d.LINK_WHITELIST]


def templates():
    """模板（K24）：用途、语言、渠道（平台）、适用店铺（店铺 key，空为全部）、正文与更新日。"""
    out = []
    for name, purpose, language, channel, stores, updated in d.TEMPLATES:
        keys = [] if stores == '全部店铺' else [STORE_NAMES[n] for n in stores.split('、')]
        out.append({
            'id': entity_id('template', name),
            'name': name,
            'purpose': PURPOSES[purpose],
            'language': LANGUAGES[language],
            'platform': CHANNEL_PLATFORMS[channel],
            'stores': keys,
            'body': d.TEMPLATE_BODIES[name],
            'updatedAt': at('%s 10:00' % updated),
        })
    return out


def factories():
    return [{
        'code': f['code'],
        'scope': f['scope'],
        'contact': f['contact'],
        'head': f['head'],
        'mailboxes': list(f['mail']),
    } for f in d.FACTORIES.values()]


def parts():
    return [{
        'sku': sku,
        'name': name,
        'category': d.PART_CATEGORY[sku],
        'factory': d.PART_FACTORY[sku],
    } for sku, name in d.PARTS.items()]


def ratios(r):
    return {k: {'fsh': r[k][0], 'factory': r[k][1]} for _, k in d.RATIO_LABELS}


def responsibility_ratios():
    return [{'responsibility': resp, 'ratios': ratios(r)} for resp, r in d.RATIO_RULE.items()]


# ---------------------------------------------------------------- 工单（P04；状态照 6.1，待办 02）
def p1_reply_of(t):
    """示例工单里我方回复的正文：回放判为「已回复」的（等客户，或因客户未回复关闭）每张都要有，其余不能有。"""
    replied = t['status'] == '等客户' or t.get('close_reason') == '客户未回复'
    if replied != (t['no'] in d.P1_REPLIES):
        raise ValueError('P1_REPLIES 要正好是已回复的示例工单：%s' % t['no'])
    return d.P1_REPLIES.get(t['no'])


def tickets():
    out = []
    for t in d.launch_tickets():
        out.append({
            'no': t['no'],
            'subject': t['subject'],
            'customer': t['customer'],
            'storeKey': store_key(t['store']),
            'channel': t['channel'],
            'site': t['site'],
            'source': t['source'],
            'status': t['status'],
            'handoffReason': t.get('handoff_reason'),
            'closeReason': t.get('close_reason'),
            'lastInboundAt': at(t['last_in'] if len(t['last_in']) > 5 else d.NOW[5:10] + ' ' + t['last_in']),
            'order': t.get('order'),
            'from': t.get('from'),
            # 来信的正文（直邮的两张，待办 17）；没有的回放时正文即主题
            'body': d.P1_LETTER_BODIES.get(t['no']),
            # 我方回复的正文（不含签名，回放时接店铺签名）：等客户的与因「客户未回复」关闭的才有，与回放的判断一致
            'reply': p1_reply_of(t),
            # 原型画面在演示时刻显示的 SLA（剩余或结果）与色调；系统按来信重新计算，这里只作核对用
            'slaDisplay': {'text': t['sla_left'], 'level': t['sla_level'], 'internalTarget': t.get('sla_kind') == '内部目标'},
        })
    return out


# ---------------------------------------------------------------- 台账（P13 第一阶段，S13–S15，R-AS-08）
MONEY_PREFIX = {'MX$': 'MXN', 'CA$': 'CAD', '$': 'USD'}


def parse_original(s):
    """'MX$889.00' → ('MXN', '889.00')。"""
    for prefix, cur in MONEY_PREFIX.items():
        if s.startswith(prefix):
            return cur, '%.2f' % float(s[len(prefix):].replace(',', ''))
    raise ValueError('无法识别的原币金额：%r' % s)


def fee(r, field, orig_field=None):
    """一个费用项：原币金额、币种、冻结的美元金额与汇率日期；未填为 None。"""
    usd = r.get(field)
    if usd is None:
        return None
    orig = r.get(orig_field) if orig_field else None
    if orig:
        cur, amount = parse_original(orig)
        return {'amount': amount, 'currency': cur, 'usd': money(usd), 'rateDate': date(r.get('rate_date') or r['fee_date'])}
    return {'amount': money(usd), 'currency': 'USD', 'usd': money(usd), 'rateDate': None}


def claim_target(text):
    """原型的索赔对象写成一句话（「向 USPS 索赔」「向易仓索赔（错发）」）；R-AS-08 的取值只有承运商与易仓"""
    return '易仓' if '易仓' in text else '承运商'


def ledger():
    out = []
    for r in d.p1_ledger_rows():
        owner = member_key(r['owner'])
        out.append({
            'no': r['no'],
            'status': r['status'],
            'storeKey': store_key(r['store']),
            'site': r['site'],
            'order': r.get('order'),
            'customer': r['customer'],
            'ticket': r.get('ticket'),
            'method': r['method'],
            'responsibility': r['resp'],
            'responsibilityReason': r.get('reason'),
            'part': {'sku': r['part'], 'qty': r['qty']} if r.get('part') else None,
            'factory': r.get('factory'),
            'shipper': r.get('shipper'),
            'carrier': r.get('carrier'),
            'shipDate': date(r.get('ship_date')),
            'tracking': r.get('tracking'),
            'claim': {'target': claim_target(r['claim']), 'state': r['claim_state']} if r.get('claim') else None,
            'fees': {
                'product': fee(r, 'product'),
                'freight': fee(r, 'freight'),
                'compensation': fee(r, 'comp', 'comp_orig'),
                'other': fee(r, 'other'),
            },
            'ratios': ratios(r['ratios']),
            'feeDate': date(r['fee_date']),
            'completedAt': at(r.get('done')),
            'ownerKey': owner,
            # 第一期台账一律为手工登记，登记人取负责人（原型的 reg 字段不转换）
            'registeredByKey': owner,
            'createdVia': '手工登记',
        })
    return out


# ---------------------------------------------------------------- Shopify 订单（待办 11）
def shopify_orders():
    out = []
    for name, o in d.SHOPIFY_ORDERS_P1.items():
        street, unit, city, province, zip_, country = o['ship_to']
        out.append({
            'name': name,
            'storeKey': store_key(o['store']),
            'customer': o['customer'],
            'email': o.get('email'),
            'placedAt': at(o['placed']),
            'updatedAt': at(o['updated']),
            'lineItems': [{'title': t, 'quantity': q} for t, q in o['items']],
            'total': {'amount': money(o['total']), 'currency': 'USD'},
            'financialStatus': o['paid'],
            'fulfillmentStatus': o['fulfilled'],
            'shipTo': {'address1': street, 'address2': unit, 'city': city, 'province': province,
                       'zip': zip_, 'country': country},
            'tracking': {'company': o['tracking'][0], 'number': o['tracking'][1]} if o['tracking'] else None,
        })
    return out


# ---------------------------------------------------------------- 亚马逊订单（待办 12）
def amazon_orders():
    out = []
    for order_id, o in d.AMAZON_ORDERS_P1.items():
        city, state, zip_, country = o['ship_to']
        amount, currency = o['total']
        out.append({
            'orderId': order_id,
            'storeKey': store_key(o['store']),
            'site': o['site'],
            'placedAt': at(o['placed']),
            'updatedAt': at(o['updated']),
            'lineItems': [{'title': t, 'quantity': q} for t, q in o['items']],
            'total': {'amount': money(amount), 'currency': currency},
            'status': o['status'],
            'fulfillmentChannel': o['fulfil'],
            'shipBy': at(o['ship_by']),
            'deliverBy': at(o['deliver_by']),
            'shipTo': {'city': city, 'stateOrRegion': state, 'postalCode': zip_, 'countryCode': country},
            'tracking': {'carrier': o['tracking'][0], 'number': o['tracking'][1]} if o['tracking'] else None,
        })
    return out


# ---------------------------------------------------------------- 物流轨迹（待办 17）
def trackings():
    out = []
    for number, t in d.TRACKING_P2.items():
        out.append({
            'number': number,
            'carrier': t['carrier'],
            'events': [{'at': at(when), 'description': text, 'location': where, 'stage': stage}
                       for when, text, where, stage in t['events']],
            'estimate': {'from': at(t['estimate'][0]), 'to': at(t['estimate'][1])} if t['estimate'] else None,
        })
    return out


# ---------------------------------------------------------------- P05 时间线（I18）
def ticket_timeline():
    o = d.P1_OLIVER
    entries = []
    for day, hhmm, kind, body in o['timeline']:
        when = at('%s %s' % (day[:5], hhmm))
        # 来信与我方回复都经同一个店铺邮箱（mailbox），P05 写「我方 · 发件邮箱」
        e = {'at': when, 'direction': 'outbound' if kind == 'out' else 'inbound', 'body': body, 'markedNoReply': None}
        if kind == 'marked':
            e['markedNoReply'] = {'byKey': member_key(o['marked_by']), 'at': at(o['marked_at'])}
        entries.append(e)
    flow = []
    for status, when, who_event in o['flow']:
        actor, event = who_event.split(' · ')
        # 状态按第一期数据迁移映射表换成 6.1 的（待回复 → 转人工，待办 02）
        flow.append({'status': d.P1_LAUNCH_STATUS.get(status, status), 'at': at(when), 'actor': actor, 'event': event})
    sla = [{'inboundAt': at(inbound), 'result': result, 'tone': tone, 'note': note} for inbound, result, tone, note in o['sla']]
    return {
        'ticket': o['ticket'],
        'mailbox': o['mailbox'],
        'entries': entries,
        'statusFlow': flow,
        'sla': sla,
        # 首次上线的规则：已解决从标记时刻起算 7 天（R-TK-05，待办 02）
        'autoCloseAt': at(d.P1_LAUNCH_OLIVER_CLOSE_AT),
        'closeReason': o['close_reason'],
        # 画面时刻为 09-10 09:05，订单卡最近同步取其之前
        'orderSyncedAt': at('09-10 ' + o['order_synced']),
    }


# ---------------------------------------------------------------- 标记无需回复（I18，待办 17）
def no_reply_marks():
    """被「标记无需回复」的示例来信：P05 时间线那张（P1_OLIVER）与已解决的其余示例工单（P1_EXTRA_MARKS）。
    回放后由 ticket 按来信到达时刻找到这封信，以标记人的身份在标记时刻标记（整天平移时跟着平移）。"""
    o = d.P1_OLIVER
    out = [{'ticket': o['ticket'], 'inboundAt': at('%s %s' % (day[:5], hhmm)), 'byKey': member_key(o['marked_by']), 'at': at(o['marked_at'])}
           for day, hhmm, kind, _ in o['timeline'] if kind == 'marked']
    p1 = {t['no']: t for t in d.p1_tickets()}
    for no, (inbound, by, when) in d.P1_EXTRA_MARKS.items():
        # 其余示例工单只回放一封来信（最近来信），标记的就是它
        if p1[no]['last_in'] != inbound or d.P1_STATUS.get(no) != '已解决':
            raise ValueError('P1_EXTRA_MARKS 的 %s 要是已解决工单的最近来信' % no)
        out.append({'ticket': no, 'inboundAt': at(inbound), 'byKey': member_key(by), 'at': at(when)})
    return out


# ---------------------------------------------------------------- 自动回复（I18）
def auto_reply():
    a = d.P1_AUTO_REPLY
    producer = [t for t in d.p1_tickets() if t['source'] == '生产厂']
    if len(producer) != 1:
        raise ValueError('自动回复的示例要对上唯一一张生产厂工单，实际有 %d 张' % len(producer))
    name, value = a['header'].split(': ', 1)
    return {'ticket': producer[0]['no'], 'from': a['from'], 'at': at(a['at']), 'headers': {name: value}, 'body': a['body']}


# ---------------------------------------------------------------- 未归属店铺来信（I17，待办 15）
def unassigned_mail():
    """Fake Gmail 回放的未归属店铺来信：落在哪个同步的店铺邮箱、收件地址与它所在的头字段、发件域、到达时刻（演示当天）。"""
    return [{
        'customer': m['customer'],
        'subject': m['subject'],
        'mailbox': m['mailbox'],
        'to': m['to'],
        'toHeader': m['to_hdr'],
        'fromDomain': m['from_domain'],
        'at': at('%s %s' % (d.NOW[5:10], m['at'])),
    } for m in d.UNASSIGNED_MAIL]


# ---------------------------------------------------------------- 站内通知（G10）
# 原型的图标 → 第一期的通知类型（contracts 的 notificationTypes）；不在表里的不转换：新审批单（approve）是第二期的；
# 未归属店铺来信（store）由回放的未归属来信进队列时真的发出（待办 15），不再预置
NOTIFICATION_TYPES = {'check_c': 'channel_recovered', 'alert': 'channel_disconnected'}
# 原型的对象写法 → 关联对象（类型与 id）
NOTIFICATION_OBJECTS = {'P18 · Gmail': ('channel', 'gmail')}
NOTIFICATION_RECIPIENT = 'zhoumin'  # data.py：周敏 · 客服主管的面板


def notifications():
    out = []
    for hhmm, _tone, icon_name, title, desc, obj, read in d.NOTIFICATIONS:
        kind = NOTIFICATION_TYPES.get(icon_name)
        if kind is None:
            continue
        object_type, object_id = NOTIFICATION_OBJECTS[obj]
        out.append({
            'id': entity_id('notification', '%s %s %s' % (hhmm, title, desc)),
            'recipientKey': NOTIFICATION_RECIPIENT,
            'type': kind,
            'title': title,
            'body': desc,
            'object': {'type': object_type, 'id': object_id, 'label': obj},
            # 当天的只写时:分，之前的写「月-日 时:分」（G10）
            'at': at(hhmm if len(hhmm) > 5 else '%s %s' % (d.NOW[5:10], hhmm)),
            'read': read,
        })
    return out


MODEL_THINKING = {'模型默认': 'default', '关': 'off', '开': 'on', '—': None}


def models():
    """P25 模型与 P26 模型熔断卡的示例（合并期待办 07）：11 个用途的配置与近 24 小时数字、摘要的主模型熔断、备用的实际型号、
    triage、draft、check 备用的硬规则层、排队等 AI 的来信。"""
    today = d.NOW[5:10]
    uses = []
    for code, _name, main, backup, think, tmo, pv, _state, calls, fail, cost in d.MODEL_USES:
        uses.append({
            'use': code,
            'primaryModel': main,
            'fallbackModel': None if backup in ('未配置', '—') else backup,
            'thinking': MODEL_THINKING[think],
            'timeoutSeconds': int(tmo.rstrip('s')),
            'promptVersion': None if pv == '—' else pv,
            'calls24h': int(calls),
            'failureRate': round(float(fail.rstrip('%')) / 100, 6),
            'costUsd': money(float(cost.lstrip('$'))),
        })
    b = d.MODEL_BREAKER_DEMO
    return {
        'uses': uses,
        'breaker': {'use': b['use'], 'openedAt': at('%s %s' % (today, b['at'])), 'reason': b['why'],
                    'probeAt': at('%s %s' % (today, b['probe']))},
        'drift': [{'use': code, 'which': 'primary' if which == 'main' else 'fallback', 'actualModel': actual,
                   'firstSeenAt': at('%s %s' % (today, seen))}
                  for (code, which), (actual, seen) in d.MODEL_DRIFT_DEMO.items()],
        'fallbackHardRule': [{'use': code, 'result': 'passed' if k[0] == '已过' else 'failed', 'at': date(k[1])}
                             for code, k in d.MODEL_BACKUP_CHECK.items()],
        'aiBacklog': {'count': d.AI_BACKLOG_DEMO['n'], 'earliest': at('%s %s' % (today, d.AI_BACKLOG_DEMO['earliest']))},
    }


# G10 各小样的示例通知（第 59 张）：① 周敏的完整面板（含第一期不转的「新审批单」）与补充小样 ⑧⑨⑪–⑭，只给截图核对用——
# e2e 按它桩出面板接口，不灌进库（库里的 notifications 只有上面第一期的两条）。时刻、色调、图标照原型；通知类型按标题认，
# 关联对象按原型的对象写法认（contracts 的 notificationObjectTypes）。意图、动作分级的格与知识条目还没有 contracts 的键，id 用名称
NOTIFICATION_SAMPLE_TYPES = [
    (r'Gmail 已恢复', 'channel_recovered'),
    (r'Gmail 连接异常', 'channel_disconnected'),
    (r'未归属店铺来信$', 'unassigned_mail'),
    (r'新审批单', 'approval_new'),
    (r'来信 SLA 已超时', 'sla_breached'),
    (r'重复联系 2 次', 'repeat_contact_urgent'),
    (r'售后单需要回复客户', 'aftersales_reply_needed'),
    (r'回复发送失败', 'reply_send_failed'),
    (r'(工单|售后单)待改派', 'reassign_queue'),
    (r'动作分级已熔断', 'action_tier_breaker'),
    (r'自动发送已熔断', 'auto_send_breaker'),
    (r'安全事故', 'safety_incident'),
    (r'今日待抽检', 'sampling_daily'),
    (r'抽检不足', 'sampling_insufficient'),
    (r'定向抽检', 'targeted_sampling_alert'),
    (r'.+已满足放开条件', 'release_ready'),
    (r'知识条目 7 天后过期', 'knowledge_entry_expiring'),
    (r'知识库待审核', 'knowledge_review_digest'),
    (r'上周新增知识缺口', 'knowledge_gap_weekly'),
    (r'等外部已满', 'awaiting_external_due'),
    (r'AI 起草已恢复', 'ai_recovered'),
    (r'AI 起草暂不可用', 'ai_unavailable'),
]
# 改派队列的店铺：原型的说明里写店铺名（「…，Forcome Auto 有 2 张…」）
REASSIGN_STORE = re.compile(r'，(.+?) 有 \d+ 张')


def sample_type(title):
    for pattern, kind in NOTIFICATION_SAMPLE_TYPES:
        if re.match(pattern, title):
            return kind
    raise ValueError('认不出的示例通知：%r' % title)


def sample_object(label, title, desc, day):
    """原型的对象写法 → 关联对象（类型与 id）"""
    if label.startswith('T-'):
        return 'ticket', label
    if label.startswith('AP-'):
        return 'approval', label
    if label in NOTIFICATION_OBJECTS:
        return NOTIFICATION_OBJECTS[label]
    if label in ('P04 · 未分配', 'P13 · 待分配'):
        store = entity_id('store', store_key(REASSIGN_STORE.search(desc).group(1)))
        return ('unassigned_tickets' if label == 'P04 · 未分配' else 'unassigned_aftersales'), store
    if label == 'P19 · 动作分级':
        return 'action_tiers', title.split(' · ', 1)[1]
    fixed = {
        'P04 · 未归属店铺': ('message', entity_id('message', desc)),
        'P04 · 待抽检': ('sampling', day),
        'P16 · 待审核': ('knowledge_review', day),
        'P16 · 知识缺口': ('knowledge_gap', day),
        'P26 · 模型调用': ('setting', 'health'),
    }
    if label in fixed:
        return fixed[label]
    page, name = label.split(' · ', 1)
    return {'P19': ('intent', name), 'P16': ('knowledge_entry', name)}[page]


# (小样, 接收人, 画面的当前时刻, 原型的通知)；⑭ 另给客服主管一份：同一条对他是灰字（G10 ⑭）
NOTIFICATION_SAMPLES = [
    ('①', 'zhoumin', d.NOW[5:], d.NOTIFICATIONS),
    ('⑧', 'zhoumin', '09-11 13:15', d.TICKET_NOTIFICATIONS['zhoumin']),
    ('⑧', 'liting', '09-11 13:15', d.TICKET_NOTIFICATIONS['liting']),
    ('⑨', 'zhoumin', d.NOW[5:], d.REASSIGN_NOTICES),
    ('⑪', 'zhoumin', d.NOW[5:], d.AI_NOTIFICATIONS['zhoumin']),
    ('⑫', 'zhaoqian', d.NOW[5:], d.AI_NOTIFICATIONS['zhaoqian']),
    ('⑬', 'chenchen', d.NOW[5:], d.AI_NOTIFICATIONS['chenchen']),
    ('⑭', 'liuyang', d.NOW[5:], d.AI_NOTIFICATIONS['outage']),
    ('⑭', 'zhoumin', d.NOW[5:], d.AI_NOTIFICATIONS['outage']),
]


def notification_samples():
    out = []
    for sample, recipient, now, rows in NOTIFICATION_SAMPLES:
        items = []
        for hhmm, _tone, _icon, title, desc, label, read in rows:
            when = at(hhmm if len(hhmm) > 5 else '%s %s' % (d.NOW[5:10], hhmm))
            object_type, object_id = sample_object(label, title, desc, when[:10])
            items.append({
                'id': entity_id('notification-sample', '%s %s %s %s' % (sample, recipient, hhmm, title)),
                'recipientKey': recipient,
                'type': sample_type(title),
                'title': title,
                'body': desc,
                'object': {'type': object_type, 'id': object_id, 'label': label},
                'at': when,
                'read': read,
            })
        # 面板新的在前（同接口的排序）
        items.sort(key=lambda item: item['at'], reverse=True)
        out.append({'sample': sample, 'recipientKey': recipient, 'now': at(now), 'items': items})
    return out


def report_acceptance():
    """AC-P1-14 的验收日（待办 24）：P17「每日工单量」下钻示例那天（P1_DRILL，09-10）两组渠道的单数（亚马逊 52、Shopify 与邮件 21）。
    示例工单里那天只有几张，验收时另按这两个数构造客户来信（apps/server 的 reportAcceptanceMails），每封新建一张工单。"""
    day = d.P1_DRILL['label'][:5]
    _, amazon, others = [x for x in d.REPORT['daily'] if x[0] == day][0]
    assert amazon + others == d.P1_DRILL['count']
    return {'date': date(day), 'amazon': amazon, 'shopifyEmail': others}


def build():
    return {
        'meta': {
            'source': 'design/spec/data.py',
            'generator': 'scripts/fixtures/export_demo_fixture.py',
            'now': at(d.NOW[5:]),
            'timeZone': 'Asia/Shanghai',
        },
        'exchangeRates': {'base': 'USD', 'quotes': {'MXN': money(d.USD_MXN), 'CAD': money(d.USD_CAD)}},
        'members': members(),
        'directoryNewcomers': directory_newcomers(),
        'stores': stores(),
        'factories': factories(),
        'parts': parts(),
        'responsibilityRatios': responsibility_ratios(),
        'tickets': tickets(),
        'ledger': ledger(),
        # 原型用过的最大售后单序号（含第一期丢弃的待确认单 S-20260911-0022）：加载示例台账后新单号接在它之后，不与原型撞号
        'aftersalesLastSequence': max(int(a['no'][-4:]) for a in d.AFTERSALES),
        'ticketTimeline': ticket_timeline(),
        'autoReply': auto_reply(),
        'noReplyMarks': no_reply_marks(),
        'shopifyOrders': shopify_orders(),
        # 示例 Shopify 应用没开通 read_all_orders 时订单只回补 60 天（K19、K20，待办 13）
        'shopifyReadAllOrders': d.SHOPIFY_BACKFILL_DAYS >= d.AMZ_BACKFILL_DAYS,
        'amazonOrders': amazon_orders(),
        'trackings': trackings(),
        'unassignedMail': unassigned_mail(),
        'notifications': notifications(),
        'notificationSamples': notification_samples(),
        'reportAcceptance': report_acceptance(),
        'models': models(),
        'assets': assets(),
        'knowledge': knowledge_entries(),
        'linkWhitelist': link_whitelist(),
        'templates': templates(),
    }


def render():
    return json.dumps(build(), ensure_ascii=False, indent=2) + '\n'


def main():
    out = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_OUT
    os.makedirs(os.path.dirname(out), exist_ok=True)
    # 二进制写入：UTF-8 无 BOM、LF 换行，任何平台上产物逐字节相同
    with open(out, 'wb') as f:
        f.write(render().encode('utf-8'))
    print(out)


if __name__ == '__main__':
    main()
