# -*- coding: utf-8 -*-
"""
Forcome Support 统一示例数据（原型唯一数据源）

规则：
1. 所有原型页面的客户、订单、工单、售后单、审批单、金额、时间都从这里取，不得在页面里另编。
2. 演示时刻 NOW = 2026-09-11（周五）10:20，北京时间。页面上的「剩余」「已等」都按这个时刻计算。
3. 生产厂两家：FQD、FZJ（集团内部）。工作日为周一至周五 09:00–18:00，不扣节假日。
4. 站点：亚马逊 US / CA / MX，Shopify forcome.com（US、CA）与 forcome.mx（MX）；回复语言英语、西班牙语。
5. 金额：台账与结算统一用 USD；比索、加元订单保留原币，并按演示汇率 1 USD = 18.00 MXN、1 USD = 1.36 CAD 折算。
5. 数字需要合计时调用本文件里的函数，不要手算。
"""

NOW = '2026-09-11 10:20'
NOW_LABEL = '2026-09-11 周五 10:20'
USD_MXN = 18.00
USD_CAD = 1.36

# ---------------------------------------------------------------- 人员与角色
STAFF = {
    # 成员与部门来自钉钉通讯录（集团统一组织），角色、店铺范围在 P20 分配
    'liting':   {'name': '李婷', 'avatar': '婷', 'role': '坐席', 'stores': '全部店铺', 'lang': 'EN · ES', 'dept': 'FSH / 客服部', 'email': 'liting@forcome.com', 'last_login': '08:02'},
    'chenchen': {'name': '陈晨', 'avatar': '晨', 'role': '坐席', 'stores': '全部店铺', 'lang': 'ES · EN', 'dept': 'FSH / 客服部', 'email': 'chenchen@forcome.com', 'last_login': '09:15'},
    'zhoumin':  {'name': '周敏', 'avatar': '敏', 'role': '客服主管', 'stores': '全部店铺', 'dept': 'FSH / 客服部', 'email': 'zhoumin@forcome.com', 'last_login': '10:18'},
    'wanglei':  {'name': '王磊', 'avatar': '磊', 'role': '售后负责人', 'stores': '全部店铺', 'dept': 'FSH / 售后部', 'email': 'wanglei@forcome.com', 'last_login': '10:20'},
    'zhaoqian': {'name': '赵倩', 'avatar': '倩', 'role': '知识库负责人', 'stores': '全部店铺', 'dept': 'FSH / 客服部', 'email': 'zhaoqian@forcome.com', 'last_login': '09-10 18:30'},
    'liuyang':  {'name': '刘洋', 'avatar': '洋', 'role': '管理员', 'stores': '全部店铺', 'dept': 'FSH / 信息部', 'email': 'liuyang@forcome.com', 'last_login': '10:20'},
    'chengong': {'name': '陈工', 'avatar': '陈', 'role': '生产厂对接人', 'factory': 'FQD', 'dept': 'FQD / 品质部', 'last_login': '09:40'},
    'liucz':    {'name': '刘厂长', 'avatar': '刘', 'role': '生产厂负责人', 'factory': 'FQD'},
    'zhanggong': {'name': '张工', 'avatar': '张', 'role': '生产厂对接人', 'factory': 'FZJ', 'dept': 'FZJ / 品质部', 'last_login': '09-10 16:05'},
    'zhoucz':   {'name': '周厂长', 'avatar': '周', 'role': '生产厂负责人', 'factory': 'FZJ'},
}

# 钉钉通讯录里新入职、还没在 P20 分配角色的人：P20「从钉钉添加」的成员下拉列出他们（两家生产厂负责人刘厂长、周厂长同样还没有角色，
# 一并列出）；第一期示例数据与 Playwright 用（待办 06，K17 补充小样）
DINGTALK_NEWCOMERS = [
    {'key': 'wutong', 'name': '吴桐', 'avatar': '桐', 'dept': 'FSH / 客服部', 'email': 'wutong@forcome.com'},
]

# ---------------------------------------------------------------- 生产厂（集团内部，两家）
# 配件与整机全部由集团内这两家生产厂生产；售后单按 SKU 归属派发、协商、结算。SKU 清单在 P24「工厂账号」配置，上线前导入（下列为示例）。
FACTORIES = {
    'FQD': {'code': 'FQD', 'scope': '整机及结构件：整机、电池、软管、HEPA 滤芯、集尘杯', 'contact': '陈工', 'head': '刘厂长',
            'mail': ['qc@fqd-forcome.com', 'chen.gong@fqd-forcome.com']},
    'FZJ': {'code': 'FZJ', 'scope': '线材：充电线', 'contact': '张工', 'head': '周厂长', 'mail': ['service@fzj-forcome.com']},
}
PART_FACTORY = {'FC-V2-BLK': 'FQD', 'FC-V2-BT01': 'FQD', 'FC-V2-HS02': 'FQD', 'FC-V2-HF01': 'FQD', 'FC-V2-DC01': 'FQD', 'FC-V2-CB01': 'FZJ'}

# 各角色在顶栏导航里能看到的入口（没有权限的入口不显示；直接访问链接显示无权限状态 G2）
NAV_BY_ROLE = {
    '坐席':       ['收件箱', '工单', '售后', '审批', '知识库'],
    '客服主管':   ['收件箱', '工单', '售后', '审批', '知识库', '报表', '设置'],
    '售后负责人': ['收件箱', '工单', '售后', '审批', '知识库', '报表'],
    '知识库负责人': ['工单', '知识库', '报表'],
    '管理员':     ['报表', '设置'],
}
FACTORY_NAV = ['待办', '已完成', '结算']
# 第一阶段导航（prd_b 4.1「第一阶段」表）：没有收件箱、审批、知识库；售后只有 P13；设置只有 P18、P20；生产厂对接人第一阶段不分配
NAV_BY_ROLE_P1 = {
    '坐席':       ['工单', '售后'],
    '客服主管':   ['工单', '售后', '报表'],
    '售后负责人': ['工单', '售后', '报表'],
    '知识库负责人': ['工单', '报表'],
    '管理员':     ['报表', '设置'],
}

# ---------------------------------------------------------------- 店铺
STORES = [
    # 亚马逊：买家消息走亚马逊官方邮件中转，收发都在该店铺绑定的邮箱；订单经 SP-API 直读，退款与取消走 SP-API。Shopify：客服邮箱 + Admin API 写动作。
    # provider：进线邮箱的服务商（D-28，用户 2026-10-15）——每个邮箱各自选 Gmail 或 163 企业邮箱，收发都经该邮箱；示例里 Forcome Auto 的买家消息邮箱在网易企业邮箱。
    {'id': 'amz-direct', 'name': 'Forcome Direct', 'platform': '亚马逊', 'sites': ['US', 'CA', 'MX'], 'mailbox': 'amz-direct@forcome.com', 'api': 'SP-API', 'sid': '卖家 ID A1FD7Q2M9XK3LC', 'signature': 'Forcome Support', 'default_site': 'US', 'provider': 'Gmail'},
    {'id': 'amz-auto',   'name': 'Forcome Auto',   'platform': '亚马逊', 'sites': ['US'],             'mailbox': 'amz-auto@forcome.com',   'api': 'SP-API', 'sid': '卖家 ID A3KA8V1T6RW2NB', 'signature': 'Forcome Auto Care', 'default_site': 'US', 'provider': '163 企业邮箱'},
    {'id': 'shop-com',   'name': 'forcome.com',    'platform': 'Shopify', 'sites': ['US', 'CA'],      'mailbox': 'support@forcome.com',    'api': 'Admin API', 'sid': 'forcome-com.myshopify.com', 'signature': 'Forcome Support', 'default_site': 'US', 'provider': 'Gmail'},
    {'id': 'shop-mx',    'name': 'forcome.mx',     'platform': 'Shopify', 'sites': ['MX'],            'mailbox': 'support@forcome.mx',     'api': 'Admin API', 'sid': 'forcome-mx.myshopify.com', 'signature': 'Forcome México', 'default_site': 'MX', 'provider': 'Gmail'},
]
# 店铺默认站点（来信无订单时用，D-23；P18 站点列加粗、K8）
STORE_DEFAULT_SITE = {s['id']: s['default_site'] for s in STORES}

# ---------------------------------------------------------------- 配件与商品
PARTS = {
    'FC-V2-HF01': 'HEPA 滤芯组件',
    'FC-V2-HS02': '软管',
    'FC-V2-BT01': '电池',
    'FC-V2-CB01': '充电线',
    'FC-V2-DC01': '集尘杯',
    'FC-V2-BLK':  '车载吸尘器 V2 黑色（整机）',
}

# ---------------------------------------------------------------- 工单
# status 取值只能是：分诊中 待审草稿 待审批 转人工 等客户 等内部 等外部 已解决 已关闭 已合并
TICKETS = [
    {'no': 'T-20260902-0071', 'customer': 'Mateo Rivas', 'store': 'Forcome Direct', 'channel': '亚马逊', 'site': 'MX',
     'subject': 'El aspirador dejó de funcionar en menos de una semana', 'intent': '退货与退款', 'sentiment': '负面', 'priority': '紧急',
     'status': '转人工', 'reason': '平台风险 · 差评威胁；重复联系 1 次', 'owner': '陈晨', 'sla_left': '0h 55m', 'sla_level': 'danger',
     'last_in': '09-10 11:15', 'order': '302-8811234-9901122', 'tags': [], 'lang': '西班牙语',  # 风险由横幅表达，不另打手工标签（修-B07）
     'aftersales': ['S-20260903-0012', 'S-20260911-0020']},
    {'no': 'T-20260910-0192', 'customer': 'Sarah Mitchell', 'store': 'Forcome Direct', 'channel': '亚马逊', 'site': 'US',
     'subject': "Tracking hasn't updated since Sep 5", 'intent': '未收到与异常', 'sentiment': '负面', 'priority': '高',
     'status': '待审草稿', 'owner': '李婷', 'sla_left': '5h 40m', 'sla_level': 'warning', 'last_in': '09-10 16:00',
     'order': '113-4567890-1234567', 'tags': ['路途急', '物流停滞'], 'lang': '英语'},
    {'no': 'T-20260910-0195', 'customer': 'Marcus Lee', 'store': 'Forcome Auto', 'channel': '亚马逊', 'site': 'US',
     'subject': 'Received the wrong color, ordered black', 'intent': '到货问题', 'sentiment': '负面', 'priority': '普通',
     'status': '待审批', 'owner': '李婷', 'sla_left': '11h 10m', 'sla_level': 'normal', 'last_in': '09-10 21:30',
     'order': '113-9988776-5544332', 'tags': [], 'lang': '英语', 'aftersales': ['S-20260911-0021']},
    {'no': 'T-20260910-0176', 'customer': 'Emily Chen', 'store': 'forcome.com', 'channel': 'Shopify', 'site': 'US',
     'subject': 'Does the V2 fit a Tesla Model Y 12V socket?', 'intent': '产品咨询', 'sentiment': '中性', 'priority': '普通',
     'status': '待审草稿', 'owner': '未分配', 'sla_left': '1h 28m', 'sla_level': 'danger', 'sla_kind': '内部目标',
     'last_in': '09-10 11:48', 'order': None, 'tags': [], 'lang': '英语'},
    {'no': 'T-20260911-0031', 'customer': 'Olivia Turner', 'store': 'forcome.com', 'channel': 'Shopify', 'site': 'US',
     'subject': 'Vacuum loses suction after a few weeks', 'intent': '产品故障与使用问题', 'sentiment': '中性', 'priority': '普通',
     'status': '待审草稿', 'owner': '李婷', 'sla_left': '22h 52m', 'sla_level': 'normal', 'sla_kind': '内部目标',
     'last_in': '09-11 09:12', 'order': '#1063', 'tags': [], 'lang': '英语'},
    {'no': 'T-20260910-0170', 'customer': 'Priya Raman', 'store': 'forcome.com', 'channel': 'Shopify', 'site': 'US',
     'subject': 'Can I change my shipping address?', 'intent': '修改订单', 'sentiment': '中性', 'priority': '普通',
     'status': '待审批', 'owner': '李婷', 'sla_left': '已回复', 'sla_level': 'none', 'last_in': '09-10 10:05',
     'order': '#1057', 'tags': [], 'lang': '英语'},
    {'no': 'T-20260911-0035', 'customer': 'Ethan Brooks', 'store': 'Forcome Direct', 'channel': '亚马逊', 'site': 'US',
     'subject': 'Cable does not charge the vacuum', 'intent': '产品故障与使用问题', 'sentiment': '中性', 'priority': '普通',
     'status': '等内部', 'reason': '待售后确认 S-20260911-0022', 'owner': '李婷', 'sla_left': '已回复', 'sla_level': 'none',
     'last_in': '09-11 10:04', 'order': '114-7788990-2233441', 'tags': [], 'lang': '英语', 'aftersales': ['S-20260911-0022']},
    {'no': 'T-20260910-0201', 'customer': 'Laura Bennett', 'store': 'Forcome Auto', 'channel': '亚马逊', 'site': 'US',
     'subject': 'Filter turned yellow and suction dropped', 'intent': '产品故障与使用问题', 'sentiment': '中性', 'priority': '普通',
     'status': '等内部', 'reason': '售后单 S-20260911-0018 进行中', 'owner': '李婷', 'sla_left': '已回复', 'sla_level': 'none',
     'last_in': '09-11 08:01', 'order': '111-2233445-5566778', 'tags': [], 'lang': '英语', 'aftersales': ['S-20260911-0018']},
    {'no': 'T-20260910-0188', 'customer': 'Diego Salazar', 'store': 'Forcome Direct', 'channel': '亚马逊', 'site': 'MX',
     'subject': 'La manguera está rota', 'intent': '产品故障与使用问题', 'sentiment': '中性', 'priority': '普通',
     'status': '等内部', 'reason': '售后单 S-20260911-0019 等生产厂报价', 'owner': '陈晨', 'sla_left': '已回复', 'sla_level': 'none',
     'last_in': '09-11 07:52', 'order': '305-1122334-4455667', 'tags': [], 'lang': '西班牙语', 'aftersales': ['S-20260911-0019']},
    {'no': 'T-20260909-0142', 'customer': 'Ana Souza', 'store': 'forcome.com', 'channel': '邮件', 'site': 'US',
     'subject': 'Wholesale pricing for 200 units?', 'intent': '批发与合作', 'sentiment': '中性', 'priority': '普通',
     'status': '已解决', 'reason': '已转销售', 'owner': '陈晨', 'sla_left': '—', 'sla_level': 'none',
     'last_in': '09-09 14:00', 'order': None, 'tags': ['批发'], 'lang': '英语'},  # 18-8：「批发与合作」回复发出后转已解决（原因「已转销售」，票 20 补充修改）
    {'no': 'T-20260904-0098', 'customer': 'Oliver Grant', 'store': 'Forcome Direct', 'channel': '亚马逊', 'site': 'CA',
     'subject': 'Charger cable not working', 'intent': '产品故障与使用问题', 'sentiment': '正面', 'priority': '普通',
     'status': '已解决', 'reason': '预计 09-17 自动关闭', 'owner': '李婷', 'sla_left': '—', 'sla_level': 'none',
     'last_in': '09-10 09:00', 'order': '204-5566778-9900112', 'tags': [], 'lang': '英语', 'aftersales': ['S-20260905-0014']},
    {'no': 'T-20260909-0131', 'customer': 'Valeria Ríos', 'store': 'forcome.mx', 'channel': 'Shopify', 'site': 'MX',
     'subject': '¿Cada cuánto debo cambiar el filtro?', 'intent': '产品咨询', 'sentiment': '中性', 'priority': '普通',
     'status': '已解决', 'owner': '李婷', 'sla_left': '—', 'sla_level': 'none', 'last_in': '09-09 08:40',
     'order': None, 'tags': [], 'lang': '西班牙语'},
    {'no': 'T-20260909-0128', 'customer': 'Sofía Márquez', 'store': 'Forcome Direct', 'channel': '亚马逊', 'site': 'MX',
     'subject': 'Reembolso de mi devolución', 'intent': '退货与退款', 'sentiment': '中性', 'priority': '普通',
     'status': '等客户', 'owner': '陈晨', 'sla_left': '已回复', 'sla_level': 'none', 'last_in': '09-09 17:20',
     'order': '302-4455667-1122334', 'tags': [], 'lang': '西班牙语'},  # 等客户没有计时中的 SLA，SLA 剩余列写「已回复」（prd_c P04；待办 02 确认）
]

# 已结束的历史工单（只在客户档案、售后单里被引用）
HISTORY_TICKETS = {
    'T-20260909-0163': ('Marcus Lee', '集尘杯卡扣断裂', '已解决', 'S-20260910-0017'),
    'T-20260907-0122': ('Hannah Ross', '电池续航骤降', '已解决', 'S-20260908-0015'),
    'T-20260908-0140': ('David Park', '软管接口松脱', '已解决', 'S-20260909-0016'),
    'T-20260903-0087': ('Emily Chen', 'HEPA 滤芯发黄', '已关闭', 'S-20260904-0013'),
    'T-20260901-0059': ('Priya Raman', '包裹延误 9 天', '已关闭', 'S-20260902-0011'),
    'T-20260831-0044': ('Noah Kim', '集尘杯装不上', '已关闭', 'S-20260901-0010'),
    'T-20260614-0117': ('Sarah Mitchell', '查询物流进度', '已关闭', None),
}

# ---------------------------------------------------------------- 售后单
# status：待确认 进行中 已完成 已取消
# method（处理方式）：调整安装方式 / 寄配件 / 退款或部分补偿
# branch：易仓有货 / 易仓无货 / —
# resp（责任类型）：客户使用问题 / 产品质量问题 / 物流问题 / 其他
# filing（报备）：(类型, 状态) 类型为 快递费用 / 额外赔偿；状态为 待审批 已批准 已驳回 已作废；不需要报备写 None
# factory：只在有生产厂参与（询价、寄件或比例协商）时填写；initiator：只有路径 B（坐席提交审批时创建）才有
# ratios：承担比例按三组费用分别记 (FSH%, 工厂%)：product 产品成本 / freight 快递物流 / other 其他费用（额外赔偿 + 其他）
# ratio_state：建议 / 已确认 / 不适用
# nego（协商状态）：不适用 未发起 待工厂答复 工厂还价 待升级 已确认
# settle（结算状态）：不适用 未定 待结算 已结算
# R-AS-02 建议比例：责任类型 → 三组费用各自的 (FSH%, 工厂%)
R_FAC = {'product': (0, 100), 'freight': (0, 100), 'other': (0, 100)}      # 产品质量问题（抱怨索赔）：工厂全额
R_FSH = {'product': (100, 0), 'freight': (100, 0), 'other': (100, 0)}      # 客户使用问题（顾客购买、使用不当）、物流问题：FSH 全额
R_HALF = {'product': (50, 50), 'freight': (50, 50), 'other': (50, 50)}     # 其他（需填写理由）：对半
RATIO_RULE = {'客户使用问题': R_FSH, '产品质量问题': R_FAC, '物流问题': R_FSH, '其他': R_HALF}
RATIO_LABELS = (('产品成本', 'product'), ('快递物流', 'freight'), ('其他费用', 'other'))


def ratio_words(r, sep=' · '):
    """详情与说明里的比例写法（prd_c P13）：三组相同写「三组均 FSH x / 工厂 y」，不同时逐组列出。"""
    v = set(r.values())
    if len(v) == 1:
        f, c = v.pop()
        return '三组均 FSH %d / 工厂 %d' % (f, c)
    return sep.join('%s FSH %d / 工厂 %d' % (lab, r[k][0], r[k][1]) for lab, k in RATIO_LABELS)


AFTERSALES = [
    {'no': 'S-20260901-0010', 'factory': None, 'customer': 'Noah Kim', 'store': 'Forcome Direct', 'site': 'US', 'ticket': 'T-20260831-0044',
     'method': '调整安装方式', 'branch': '—', 'resp': '客户使用问题', 'part': None, 'qty': 0, 'tracking': None,
     'product': 0.0, 'freight': 0.0, 'comp': 0.0, 'other': 0.0, 'filing': None, 'ratios': R_FSH, 'ratio_state': '不适用',
     'nego': '不适用', 'settle': '不适用', 'status': '已完成', 'step': '已完成', 'waiting': '—', 'owner': '王磊', 'reg': '自动'},
    {'no': 'S-20260902-0011', 'factory': None, 'customer': 'Priya Raman', 'store': 'forcome.com', 'site': 'US', 'ticket': 'T-20260901-0059',
     'method': '退款或部分补偿', 'branch': '—', 'resp': '物流问题', 'part': None, 'qty': 0, 'tracking': None,
     'product': 0.0, 'freight': 0.0, 'comp': 12.00, 'other': 0.0, 'filing': ('额外赔偿', '已批准'), 'ratios': R_FSH, 'ratio_state': '不适用',
     'nego': '不适用', 'settle': '不适用', 'status': '已完成', 'claim': '向 UPS 索赔', 'claim_state': '索赔中', 'step': '已完成 · 向 UPS 索赔中', 'waiting': '—', 'owner': '王磊', 'initiator': '陈晨', 'reg': '自动'},
    {'no': 'S-20260903-0012', 'factory': 'FQD', 'customer': 'Mateo Rivas', 'store': 'Forcome Direct', 'site': 'MX', 'ticket': 'T-20260902-0071',
     'method': '寄配件', 'branch': '易仓无货', 'resp': '产品质量问题', 'part': 'FC-V2-BT01', 'qty': 1, 'tracking': 'YT2625100012340921',
     'product': 9.80, 'freight': 13.60, 'comp': 0.0, 'other': 0.0, 'filing': ('快递费用', '已批准'), 'ratios': R_FAC, 'ratio_state': '建议',
     'counter': R_HALF, 'nego': '待升级', 'settle': '未定', 'status': '已完成', 'step': '比例协商 · 待升级', 'waiting': '双方负责人',
     'waited': '2 天', 'owner': '王磊', 'reg': '王磊手工'},
    {'no': 'S-20260904-0013', 'factory': 'FQD', 'customer': 'Emily Chen', 'store': 'forcome.com', 'site': 'US', 'ticket': 'T-20260903-0087',
     'method': '寄配件', 'branch': '易仓有货', 'resp': '产品质量问题', 'part': 'FC-V2-HF01', 'qty': 2, 'tracking': '1Z4R28830358229041',
     'product': 6.40, 'freight': 6.80, 'comp': 0.0, 'other': 0.0, 'filing': ('快递费用', '已批准'), 'ratios': R_FAC, 'ratio_state': '已确认',
     'nego': '已确认', 'settle': '已结算', 'batch': '2026-09-FQD-A', 'status': '已完成', 'step': '已完成 · 已结算', 'waiting': '—', 'owner': '王磊', 'reg': '自动'},
    {'no': 'S-20260905-0014', 'factory': 'FZJ', 'customer': 'Oliver Grant', 'store': 'Forcome Direct', 'site': 'CA', 'ticket': 'T-20260904-0098',
     'method': '寄配件', 'branch': '易仓有货', 'resp': '产品质量问题', 'part': 'FC-V2-CB01', 'qty': 1, 'tracking': '1Z4R28830358229052',
     'product': 1.40, 'freight': 5.90, 'comp': 0.0, 'other': 0.0, 'filing': ('快递费用', '已批准'), 'ratios': R_FAC, 'ratio_state': '已确认',
     'nego': '已确认', 'settle': '已结算', 'batch': '2026-09-FZJ-A', 'status': '已完成', 'step': '已完成 · 已结算', 'waiting': '—', 'owner': '王磊', 'reg': '自动'},
    {'no': 'S-20260908-0015', 'factory': 'FQD', 'customer': 'Hannah Ross', 'store': 'Forcome Direct', 'site': 'US', 'ticket': 'T-20260907-0122',
     'method': '寄配件', 'branch': '易仓无货', 'resp': '其他', 'part': 'FC-V2-BT01', 'qty': 1, 'tracking': 'YT2625100012345678',
     'product': 9.80, 'freight': 12.30, 'comp': 0.0, 'other': 0.0, 'filing': ('快递费用', '已批准'), 'ratios': R_HALF, 'ratio_state': '已确认',
     'nego': '已确认', 'settle': '待结算', 'status': '已完成', 'step': '待内部结算', 'waiting': '月度结算', 'owner': '王磊', 'reg': '王磊手工'},
    {'no': 'S-20260909-0016', 'factory': None, 'customer': 'David Park', 'store': 'forcome.com', 'site': 'US', 'ticket': 'T-20260908-0140',
     'method': '寄配件', 'branch': '易仓有货', 'resp': '客户使用问题', 'part': 'FC-V2-HS02', 'qty': 1, 'tracking': '1Z4R28830358229088',
     'product': 2.60, 'freight': 6.80, 'comp': 0.0, 'other': 0.0, 'filing': ('快递费用', '已批准'), 'ratios': R_FSH, 'ratio_state': '不适用',
     'nego': '不适用', 'settle': '不适用', 'status': '已完成', 'step': '已完成', 'waiting': '—', 'owner': '王磊', 'reg': '自动'},
    {'no': 'S-20260910-0017', 'factory': 'FQD', 'customer': 'Marcus Lee', 'store': 'Forcome Direct', 'site': 'US', 'ticket': 'T-20260909-0163',
     'method': '寄配件', 'branch': '易仓有货', 'resp': '产品质量问题', 'part': 'FC-V2-DC01', 'qty': 1, 'tracking': '1Z4R28830358229101',
     'product': 4.10, 'freight': 6.80, 'comp': 0.0, 'other': 0.0, 'filing': ('快递费用', '已批准'), 'ratios': R_FAC, 'ratio_state': '已确认',
     'nego': '已确认', 'settle': '待结算', 'status': '已完成', 'step': '待内部结算', 'waiting': '月度结算', 'owner': '王磊', 'reg': '自动'},
    {'no': 'S-20260911-0018', 'factory': 'FQD', 'customer': 'Laura Bennett', 'store': 'Forcome Auto', 'site': 'US', 'ticket': 'T-20260910-0201',
     'method': '寄配件', 'branch': '易仓无货', 'resp': '产品质量问题', 'part': 'FC-V2-HF01', 'qty': 1, 'tracking': None,
     'product': 3.20, 'freight': 11.50, 'comp': 0.0, 'other': 0.0, 'filing': ('快递费用', '待审批'), 'ratios': R_FAC, 'ratio_state': '建议',
     'nego': '未发起', 'settle': '未定', 'status': '进行中', 'step': '报备审批 · 快递费用', 'waiting': '客服主管 周敏', 'waited': '39m',
     'owner': '王磊', 'reg': '自动', 'approval': 'AP-20260911-003'},
    {'no': 'S-20260911-0019', 'factory': 'FQD', 'customer': 'Diego Salazar', 'store': 'Forcome Direct', 'site': 'MX', 'ticket': 'T-20260910-0188',
     'method': '寄配件', 'branch': '易仓无货', 'resp': '产品质量问题', 'part': 'FC-V2-HS02', 'qty': 2, 'tracking': None,
     'product': None, 'freight': None, 'comp': 0.0, 'other': 0.0, 'filing': None, 'ratios': R_FAC, 'ratio_state': '建议',
     'nego': '未发起', 'settle': '未定', 'status': '进行中', 'step': '生产厂报价', 'waiting': '生产厂 FQD', 'waited': '1h 30m · 09-15 周二 09:00 截止',
     'owner': '王磊', 'reg': '自动'},
    {'no': 'S-20260911-0020', 'factory': 'FQD', 'customer': 'Mateo Rivas', 'store': 'Forcome Direct', 'site': 'MX', 'ticket': 'T-20260902-0071',
     'method': '退款或部分补偿', 'branch': '—', 'resp': '产品质量问题', 'part': None, 'qty': 0, 'tracking': None,
     'product': 0.0, 'freight': 0.0, 'comp': 49.39, 'comp_orig': 'MX$889.00', 'other': 0.0, 'filing': ('额外赔偿', '待审批'), 'ratios': R_FAC, 'ratio_state': '建议',
     'nego': '未发起', 'settle': '未定', 'status': '进行中', 'step': '报备审批 · 额外赔偿', 'waiting': '客服主管 周敏', 'waited': '50m',
     'owner': '王磊', 'initiator': '陈晨', 'reg': '自动', 'approval': 'AP-20260911-001'},
    {'no': 'S-20260911-0021', 'factory': None, 'customer': 'Marcus Lee', 'store': 'Forcome Auto', 'site': 'US', 'ticket': 'T-20260910-0195',
     'method': '寄配件', 'branch': '易仓有货', 'resp': '物流问题', 'part': 'FC-V2-BLK', 'qty': 1, 'tracking': None,
     'product': 18.00, 'freight': 8.40, 'comp': 0.0, 'other': 0.0, 'filing': ('快递费用', '待审批'), 'ratios': R_FSH, 'ratio_state': '不适用',
     'nego': '不适用', 'settle': '不适用', 'claim': '向易仓索赔（错发）', 'claim_state': '待发起', 'status': '进行中', 'step': '报备审批 · 快递费用', 'waiting': '客服主管 周敏',
     'waited': '45m', 'owner': '王磊', 'initiator': '李婷', 'reg': '自动', 'approval': 'AP-20260911-002'},
    {'no': 'S-20260911-0022', 'factory': 'FZJ', 'customer': 'Ethan Brooks', 'store': 'Forcome Direct', 'site': 'US', 'ticket': 'T-20260911-0035',
     'method': '寄配件', 'branch': '易仓有货', 'resp': '产品质量问题', 'part': 'FC-V2-CB01', 'qty': 1, 'tracking': None,
     'product': 1.40, 'freight': 5.90, 'comp': 0.0, 'other': 0.0, 'filing': None, 'ratios': R_FAC, 'ratio_state': '建议',
     'nego': '未发起', 'settle': '未定', 'status': '待确认', 'step': '确认责任与处理方式', 'waiting': '售后负责人 王磊', 'waited': '15m',
     'owner': '王磊', 'reg': '自动'},
]

# ---------------------------------------------------------------- 审批单（动作审批与报备合一）
# status：待审批 执行中 已执行 执行失败 已驳回 已撤回（「已超时」是标记，「已批准」是审批项状态，都不是审批单状态）
APPROVALS = [
    {'no': 'AP-20260911-001', 'at': '09:30', 'by': '陈晨', 'ticket': 'T-20260902-0071', 'aftersales': 'S-20260911-0020', 'customer': 'Mateo Rivas',
     'store': 'Forcome Direct', 'site': 'MX',
     'filings': [('额外赔偿', 'MX$889.00（≈ $49.39）', '免退货全额退款')],
     'actions': [('亚马逊退款 MX$889.00', 'SP-API', None)],
     'reply': '西班牙语回复，退款成功后自动发出', 'approver': '客服主管', 'deadline': '13:30', 'left': '3h 10m', 'status': '待审批'},
    {'no': 'AP-20260911-002', 'at': '09:35', 'by': '李婷', 'ticket': 'T-20260910-0195', 'aftersales': 'S-20260911-0021', 'customer': 'Marcus Lee',
     'store': 'Forcome Auto', 'site': 'US',
     'filings': [('快递费用', '$8.40', '错发换发，UPS Ground')],
     'actions': [('易仓创建售后出库单：易仓 US · 整机黑色 ×1', '积加（易仓）', None)],
     'reply': '英语回复，出库单创建成功后自动发出', 'approver': '客服主管', 'deadline': '13:35', 'left': '3h 15m', 'status': '待审批'},
    {'no': 'AP-20260911-003', 'at': '09:41', 'by': '系统', 'ticket': 'T-20260910-0201', 'aftersales': 'S-20260911-0018', 'customer': 'Laura Bennett',
     'store': 'Forcome Auto', 'site': 'US',
     'filings': [('快递费用', '$11.50', '生产厂直寄美国，云途专线')],
     'actions': [('在工厂工作台生成寄件任务', '工厂工作台', None)],
     'reply': None, 'approver': '客服主管', 'deadline': '13:41', 'left': '3h 21m', 'status': '待审批'},
    {'no': 'AP-20260911-004', 'at': '09:48', 'by': '李婷', 'ticket': 'T-20260910-0170', 'aftersales': None, 'customer': 'Priya Raman',
     'store': 'forcome.com', 'site': 'US',
     'filings': [],
     'actions': [('Shopify 订单 #1057 改收货地址', 'Shopify Admin API', None)],
     'reply': '英语回复，地址修改成功后自动发出', 'approver': '客服主管或售后负责人', 'deadline': '13:48', 'left': '3h 28m', 'status': '待审批'},
]
APPROVAL_LOG_TODAY = [
    ('10:12', '查询易仓 US 库存', '积加 · 自动', '失败：积加接口超时，第 2 次重试成功', 'danger'),  # 失败项红色；重试后成功按 APPROVAL_LOG_OVERRIDE 显示中性灰
    ('09:41', '发起报备 AP-20260911-003 · 快递费用 $11.50', '系统 · 自动', 'S-20260911-0018', 'success'),
    ('09:40', '生产厂提交报价，写入登记台账', '工厂工作台 · 陈工', 'S-20260911-0018', 'success'),
    ('08:50', '向生产厂 FQD 派发询价单', '系统 · 自动', 'S-20260911-0019', 'success'),
    ('08:21', '向生产厂 FQD 派发询价单', '系统 · 自动', 'S-20260911-0018', 'success'),
    ('08:02', '亚马逊退款 MX$539.00 执行成功', 'SP-API · 自动', 'T-20260909-0128 · AP-20260910-011', 'success'),
]
# P15 执行日志的显示口径：「失败后重试成功」按中性灰 + 信息图标显示（不是失败，也不需要关注）。时刻 → (色调, 说明)
APPROVAL_LOG_OVERRIDE = {'10:12': ('neutral', '重试后成功（首次积加接口超时）')}
# AP-20260911-004 改收货地址（Shopify #1057，同在旧金山）：(字段, 原值, 新值)，P15 逐字段对比
PRIYA_ADDRESS_DIFF = [('街道', '2210 Mission St', '1450 Market St'), ('门牌', 'Apt 3', 'Apt 1104'), ('城市', 'San Francisco', 'San Francisco'),
                      ('州', 'CA', 'CA'), ('邮编', '94110', '94103')]
# StatesApproval A10：AP-20260911-001 剩 1 小时提醒（remind）→ 周敏视角截图（view）→ 周敏打开加锁（lock）→ 王磊从提醒进入（backup）
APPROVAL_LOCK_DEMO = {'remind': '12:30', 'view': '12:32', 'lock': '12:33', 'backup': '12:35'}

# ---------------------------------------------------------------- 动作分级（票 17 的 17-10，PRD v2.48，D-39）
# P19「动作分级」页签：意图 × 动作 × 金额档逐格设档位。本期两档：主管审批（现在的做法）· 一步确认（坐席确认即执行，不再经主管）；
# 配置表与审批单状态机按三档设计，「AI 自动执行」只留位置，界面上不出现。上线时每一格都是主管审批。
# 金额档按订单金额折算美元：不涉及金额 · ≤ $100 · $100–$300（> $300 的审批项一律主管审批，不进表，与风险信号「高价值」开关无关；v2.50，D-41 ⑥）。
TIER_AMOUNTS = ('不涉及金额', '≤ $100', '$100–$300')
TIER_LEVELS = ('主管审批', '一步确认')
# 每行 (意图, 动作, 执行方式与前置条件, [三个金额档的格])；格：None（该动作不分这一档）· ('lock', 原因)（永远主管审批，不能升档）·
#   (档位, 升档条件)：升档条件写法同「发送方式与阈值」页签的放开条件——('up', 说明) 已满足、可升为一步确认 · ('wait', [(项, 当前, 要求, 进度%)]) 暂不满足
ACTION_TIERS = [
    ('修改订单', '改地址', '仅 Shopify · 未发货 · Shopify Admin API', [('主管审批', ('up', '58 单 · 驳回与撤回 2% · 改动作 3% · 回归 5 / 5')), None, None]),
    ('修改订单', '取消', '仅未发货 · SP-API / Shopify Admin API', [None, ('主管审批', ('wait', [('单量', '31', '50', 62)])), ('主管审批', ('wait', [('单量', '12', '50', 24)]))]),
    ('退货与退款', '退款（客户已退回商品）', '退货签收后 · SP-API / Shopify Admin API', [None, ('主管审批', ('wait', [('改动作', '14%', '10%', 71)])), ('主管审批', ('wait', [('单量', '17', '50', 34)]))]),
    ('退货与退款', '免退货退款', '报备额外赔偿 · SP-API / Shopify Admin API', [None, ('lock', '报备'), ('lock', '报备')]),
    ('未收到与异常', '补发', '创建售后出库单 · 报备快递费用 · 积加（易仓）', [None, ('lock', '报备 · FSH 现金支出'), ('lock', '报备 · FSH 现金支出')]),
    ('未收到与异常', '部分退款', '报备额外赔偿 · 不超过订单金额 · SP-API / Shopify Admin API', [None, ('lock', '报备'), ('lock', '报备')]),  # 不退货的退款即额外赔偿（v2.49）
    ('到货问题', '补发', '创建售后出库单 · 报备快递费用 · 积加（易仓）', [None, ('lock', '报备 · FSH 现金支出'), ('lock', '报备 · FSH 现金支出')]),
    # 「到货问题 · 退款」v2.49 拆成两行，写法同「退货与退款」
    ('到货问题', '退款（客户已退回商品）', '退货签收后 · SP-API / Shopify Admin API', [None, ('主管审批', ('wait', [('单量', '9', '50', 18)])), ('主管审批', ('wait', [('单量', '4', '50', 8)]))]),
    ('到货问题', '免退货退款', '报备额外赔偿 · SP-API / Shopify Admin API', [None, ('lock', '报备'), ('lock', '报备')]),
]
# 订单备注是低风险动作、直接执行（P22），不是审批项，不在表里（v2.49）
# 永远留在主管审批（17-10）：锁定，不能升档
TIER_ALWAYS = [('一切报备', '快递费用、额外赔偿（R-FL）；含报备的审批单整单由客服主管审批'),
               ('FSH 现金支出', '补发、部分补偿、免退货退款'),
               ('通知生产厂寄出', '在售后单上发起，涉及承担比例协商')]
# K30 ② 升档二次确认（修改订单 × 改地址 × 不涉及金额，09-11 演示时刻）：(项, 当前, 要求)
TIER_UP = [('单量', '近 30 天 58 单', '≥ 50 单'), ('驳回与撤回', '1 / 58（2%）', '≤ 5%'), ('改动作', '2 / 58（3%）', '≤ 10%'),
           ('回归', '修改订单 · 处理说明 v4 ·「方案与审批项」连过 5 次', '5 / 5')]  # 不看 judge 质量层（R-AP-09 ①，v2.50）
# K30 ③ 升档后的格（周敏 09-11 16:40 升档）与 ④ 熔断降回（09-16 15:05）
TIER_ON = {'by': '周敏', 'at': '09-11 16:40', 'day': '近 24 小时 6 单 · 撤销 0 · 抽检需更正 —'}  # 一步确认档没有驳回（v2.49）；抽检次日才有，没有时写「—」（v2.50）
# K30 ⑤ 暂停（v2.50）：09-12 周敏发布「修改订单」处理说明 v5 后，已升档的格暂按主管审批，「方案与审批项」连过 5 次后自动恢复
TIER_PAUSE = {'at': '09-12 11:30', 'by': '周敏', 'ver': 'v5', 'reg': '2 / 5'}
# 熔断两条（v2.49）：撤销率 = 待执行期间确认人撤销 ÷ 一步确认单数；抽检需更正率 = 随机抽检需更正 ÷ 随机抽检数；任一超过 30% 即降回
TIER_FUSE = {'at': '09-16 15:05', 'why': '24 小时内确认人撤销 3 / 8 = 38%，超过 30%', 'moved': 1}
# I34 一步确认的演示（演示时刻之后：09-12；该格 09-11 已升为一步确认）。Shopify 订单发货前改地址，不改 P01 主画面 Sarah 的示例
ONE_STEP = {
    'no': 'AP-20260912-031', 'ticket': 'T-20260912-0044', 'customer': 'Daniel Kim', 'store': 'forcome.com', 'site': 'US', 'order': '#1062',
    'by': '李婷', 'confirm_at': '10:21', 'exec_at': '10:26', 'remain': '4:52', 'order_amount': '$189.00',
    'diff': [('街道', '88 Oak Ave', '410 Pine St'), ('门牌', '—', 'Unit 5B'), ('城市', 'Portland', 'Portland'), ('州', 'OR', 'OR'), ('邮编', '97205', '97204')],
    'en': ('Hi Daniel,\n\nThanks for letting us know before your order shipped. We\'ll change the shipping address on order #1062 to '
           '410 Pine St, Unit 5B, Portland, OR 97204. The order hasn\'t shipped yet, so it will go out to the new address.\n\nBest regards,\nForcome Support'),
}
# A12 P15「已处理」按「一步确认」筛选（周敏 09-13 抽检 09-12 的一步确认单）：(审批单, 客户, 内容, 确认人, 确认时刻, 结果, 执行说明, 抽检, 挑中原因)
# 抽检量同 R-SD-03：min(当日已执行单数, max(10%, 5 单))；挑法同 R-SD-03（v2.49）：一半随机（本例 5 单取 3），另一半依次按客户再次来信、金额从高到低补满（v2.50 去掉「改过审批项」）；
# 抽检 'todo' 待抽检 | 'ok' 合格 | 'skip' 待执行期间撤销、未执行不抽检 | None 未抽中
ONE_STEP_DONE = [
    ('AP-20260912-031', 'Daniel Kim', 'Shopify #1062 改收货地址', '李婷', '10:21', '已执行', '10:26 执行 · 回复已发出', 'todo', '随机'),
    ('AP-20260912-033', 'Grace Liu', 'Shopify #1064 改收货地址', '陈晨', '11:05', '已执行', '11:10 执行 · 回复已发出', 'ok', '随机'),
    ('AP-20260912-035', 'Mia Torres', 'Shopify #1065 改收货地址', '陈晨', '12:30', '已执行', '12:35 执行 · 回复已发出', 'todo', '随机'),
    ('AP-20260912-036', 'Owen Park', 'Shopify #1066 改收货地址', '李婷', '13:40', '已撤销', '13:43 李婷撤销 · 未执行', 'skip', ''),
    ('AP-20260912-038', 'Hannah Scott', 'Shopify #1068 改收货地址', '陈晨', '15:22', '已执行', '15:27 执行 · 回复已发出', 'todo', '客户再次来信'),
    ('AP-20260912-040', 'Lucas Martin', 'Shopify #1070 改收货地址', '李婷', '16:58', '已执行', '17:03 执行 · 回复已发出', 'todo', '金额高'),
    ('AP-20260912-042', 'Ella Brooks', 'Shopify #1072 改收货地址', '陈晨', '17:30', '已执行', '17:35 执行 · 回复已发出', None, ''),
]
ONE_STEP_DAY = {'day': '09-12', 'count': 9, 'exec': 8, 'sample': 5, 'done': 1}

# ---------------------------------------------------------------- 手机审批（票 17 提案二，PRD v2.48，D-39；接入方式见 ADR 0003 修订 2026-12-04）
# 只做「待我审批」列表（按截止时间排序）与单张审批单，在钉钉里打开；新审批单、剩 1 小时与已超时、审批催办三类工作通知带「在钉钉中打开」
MOBILE_AP = {'open_at': '10:20', 'approve_at': '10:24', 'lock_by': '周敏', 'lock_at': '12:33', 'view_at': '12:35', 'timeout_at': '13:50', 'done_by': '王磊', 'done_at': '12:40'}

# StatesInbox I11 合并工单：演示时刻 NOW 之后到达的新来信（不在 TICKETS 里，P03 的 10:20 画面仍「没有其他未关闭工单」）
MERGE_DEMO = {'no': 'T-20260911-0038', 'at': '10:31', 'subject': '¿Dónde está mi reembolso?'}
# I11 补充小样 · 合并置灰 · 有未结束审批单（R-TK-04，v2.54，D-44 ①）：Marcus Lee 10:33 从亚马逊另开会话来信（演示时刻之后），建了新工单 T-20260911-0041；
# 原工单 T-20260910-0195 有待审批的 AP-20260911-002，只能作主工单、不能被并入
MERGE_BLOCK_DEMO = {'ticket': 'T-20260910-0195', 'approval': 'AP-20260911-002', 'approval_state': '待审批', 'other': 'T-20260911-0041', 'at': '10:33'}

# ---------------------------------------------------------------- 工厂任务（factory：FQD / FZJ）
FACTORY_TASKS = [
    # 当天的时间只写时分；以工作日计的时限同时写截止时刻（R-CL-02）
    {'factory': 'FQD', 'type': '询价', 'aftersales': 'S-20260911-0019', 'item': '软管 FC-V2-HS02 ×2 · 寄往墨西哥', 'state': '待处理', 'due': '剩 2 个工作日 · 09-15 周二 09:00 截止', 'at': '08:50'},
    {'factory': 'FQD', 'type': '比例协商', 'aftersales': 'S-20260903-0012', 'item': '电池 ×1 · 费用 $23.40 · FSH 提议' + ratio_words(R_FAC), 'state': '已提交', 'note': '已还价' + ratio_words(R_HALF) + '，双方负责人处理中', 'at': '09-05 10:30'},
    {'factory': 'FQD', 'type': '询价', 'aftersales': 'S-20260911-0018', 'item': 'HEPA 滤芯组件 FC-V2-HF01 ×1 · 寄往美国', 'state': '已提交', 'note': '已报价 $14.70，等 FSH 报备', 'at': '09:40'},
    {'factory': 'FQD', 'type': '比例协商', 'aftersales': 'S-20260910-0017', 'item': '集尘杯 ×1 · 费用 $10.90', 'state': '已完成', 'note': '已接受' + ratio_words(R_FAC), 'at': '09-10 17:10'},
    {'factory': 'FQD', 'type': '结算确认', 'aftersales': '批次 2026-09-FQD-A', 'item': '1 单 · 工厂承担 $13.20', 'state': '已完成', 'note': '已确认', 'at': '09-10 15:30'},
    {'factory': 'FQD', 'type': '寄件', 'aftersales': 'S-20260908-0015', 'item': '电池 FC-V2-BT01 ×1 · 寄往美国', 'state': '已完成', 'note': '已回填 YT2625100012345678', 'at': '09-09 15:30'},
    {'factory': 'FQD', 'type': '比例协商', 'aftersales': 'S-20260908-0015', 'item': '电池 ×1 · 费用 $22.10', 'state': '已完成', 'note': '已接受' + ratio_words(R_HALF), 'at': '09-09 11:20'},
    {'factory': 'FQD', 'type': '询价', 'aftersales': 'S-20260908-0015', 'item': '电池 FC-V2-BT01 ×1 · 寄往美国', 'state': '已完成', 'note': '已报价 $22.10', 'at': '09-08 10:40'},
    {'factory': 'FQD', 'type': '比例协商', 'aftersales': 'S-20260904-0013', 'item': 'HEPA 滤芯组件 ×2 · 费用 $13.20', 'state': '已完成', 'note': '已接受' + ratio_words(R_FAC), 'at': '09-05 16:40'},
    {'factory': 'FQD', 'type': '寄件', 'aftersales': 'S-20260903-0012', 'item': '电池 FC-V2-BT01 ×1 · 寄往墨西哥', 'state': '已完成', 'note': '已回填 YT2625100012340921', 'at': '09-04 16:10'},
    {'factory': 'FQD', 'type': '询价', 'aftersales': 'S-20260903-0012', 'item': '电池 FC-V2-BT01 ×1 · 寄往墨西哥', 'state': '已完成', 'note': '已报价 $23.40', 'at': '09-03 11:30'},
    {'factory': 'FZJ', 'type': '结算确认', 'aftersales': '批次 2026-09-FZJ-A', 'item': '1 单 · 工厂承担 $7.30', 'state': '已完成', 'note': '已确认', 'at': '09-10 16:05'},
    {'factory': 'FZJ', 'type': '比例协商', 'aftersales': 'S-20260905-0014', 'item': '充电线 ×1 · 费用 $7.30', 'state': '已完成', 'note': '已接受' + ratio_words(R_FAC), 'at': '09-06 10:05'},
]

# ---------------------------------------------------------------- 结算
SETTLE_BATCHES = [
    {'no': '2026-09-FQD-A', 'factory': 'FQD', 'at': '09-08', 'items': ['S-20260904-0013'], 'state': '已结算', 'note': '提前生成；陈工 09-10 15:30 确认、王磊 09-10 确认'},
    {'no': '2026-09-FZJ-A', 'factory': 'FZJ', 'at': '09-08', 'items': ['S-20260905-0014'], 'state': '已结算', 'note': '提前生成；张工 09-10 16:05 确认、王磊 09-10 确认'},
    {'no': '2026-09-FQD-B', 'factory': 'FQD', 'at': '09-30', 'items': ['S-20260908-0015', 'S-20260910-0017'], 'state': '待生成', 'note': '每月末按生产厂自动生成当月批次，可提前生成'},
]
BATCH = {b['no']: b for b in SETTLE_BATCHES}


# ---------------------------------------------------------------- 订单、库存、历史审批单（页面上引用的补充事实）
ORDERS = {
    '113-4567890-1234567': {'customer': 'Sarah Mitchell', 'item': 'V2 黑色 ×1', 'amount': '$49.99', 'date': '09-03',
                            'resend_freight': 12.40,  # A 版补发：易仓运费试算 UPS Next Day Air
                            'carrier': 'UPS', 'tracking': '1Z4R28830358229017'},
    '#1063': {'customer': 'Olivia Turner', 'item': 'V2 车载吸尘器 ×1', 'amount': '$54.99', 'date': '08-05', 'age': '37 天'},
    '302-8811234-9901122': {'customer': 'Mateo Rivas', 'item': '车载吸尘器 V2 ×1', 'amount': 'MX$889.00', 'usd': 49.39, 'delivered': '08-27'},
    '114-7788990-2233441': {'customer': 'Ethan Brooks', 'amount': '$49.99', 'date': '08-19', 'age': '23 天'},
    '111-2233445-5566778': {'customer': 'Laura Bennett', 'phone': '+1 404-555-0182', 'address': '1180 Peachtree St NE, Atlanta, GA 30309',
                            'address_new': '455 Ponce De Leon Ave NE, Atlanta, GA 30308',
                            'tracking': 'YT2625100012351234', 'freight_actual': 13.20},  # 寄件、改地址为报备通过后的后续画面
    '113-2244668-8800997': {'customer': 'Marcus Lee', 'aftersales': 'S-20260910-0017'},
    '#1049': {'customer': 'Priya Raman', 'aftersales': 'S-20260902-0011', 'refund_no': 'RF-1049-01'},
    '305-1122334-4455667': {'customer': 'Diego Salazar', 'country': '墨西哥', 'zip': '06600'},  # 询价阶段生产厂只见目的国与邮编
    # P05 订单卡（平台镜像，SP-API 非受限角色：不含买家姓名与地址明细，只有城市、州、国家）
    '204-5566778-9900112': {'customer': 'Oliver Grant', 'item': '车载吸尘器 V2 黑色 ×1', 'amount': 'CA$67.99', 'usd': 49.99, 'date': '08-20',
                            'status': '已签收', 'fulfil': 'MFN（自发货）', 'promise': '08-27', 'ship_to': 'Toronto, ON, CA',
                            'carrier': 'Canada Post', 'tracking': '7316204855219087', 'delivered': '08-26'},
}
# 第一阶段 Shopify 订单镜像的示例（待办 11）：第一阶段工单与台账引用的 Shopify 订单，Fake Shopify 回放它们（经夹具）。
# 下单与最近更新（平台 updated_at）、商品行（名称, 数量）、金额（美元）、付款与履约状态、收件地址（街道, 门牌, 城市, 州, 邮编, 国家）、
# 履约单号（承运商, 单号）；客户邮箱由夹具按客户名推出（同 Fake 来信），写了 email 的照用。#1063 的商品、金额、下单日同 ORDERS。
# #0991 是 Emily Chen 用另一个邮箱下的单：她 P04 那张联系表单工单（问能不能用在 Tesla 上）按邮箱反查零笔、不关联订单，
# 原型 P04 订单号写「—」（待办 14，协调者 2026-10-07 决定）
SHOPIFY_ORDERS_P1 = {
    '#0991': {'store': 'forcome.com', 'customer': 'Emily Chen', 'email': 'emily.c@example.com', 'placed': '08-14 16:05', 'updated': '08-18 11:20',
              'items': [('V2 车载吸尘器 白色', 1)], 'total': 48.99, 'paid': 'PAID', 'fulfilled': 'FULFILLED',
              'ship_to': ('418 SE Morrison St', None, 'Portland', 'OR', '97214', 'US'), 'tracking': ('UPS', '1Z9X4E770312345678')},
    '#1049': {'store': 'forcome.com', 'customer': 'Priya Raman', 'placed': '08-22 20:15', 'updated': '09-02 16:40',
              'items': [('V2 车载吸尘器 黑色', 1)], 'total': 54.99, 'paid': 'PARTIALLY_REFUNDED', 'fulfilled': 'FULFILLED',
              'ship_to': ('2210 Mission St', 'Apt 3', 'San Francisco', 'CA', '94110', 'US'), 'tracking': ('UPS', '1Z9X4E770398765432')},
    '#1052': {'store': 'forcome.com', 'customer': 'David Park', 'placed': '08-26 09:40', 'updated': '08-30 15:02',
              'items': [('V2 车载吸尘器 黑色', 1)], 'total': 54.99, 'paid': 'PAID', 'fulfilled': 'FULFILLED',
              'ship_to': ('1100 Congress Ave', None, 'Austin', 'TX', '78701', 'US'), 'tracking': ('UPS', '1Z9X4E770355501234')},
    '#1057': {'store': 'forcome.com', 'customer': 'Priya Raman', 'placed': '09-09 18:20', 'updated': '09-09 18:21',
              'items': [('V2 车载吸尘器 黑色', 1)], 'total': 54.99, 'paid': 'PAID', 'fulfilled': 'UNFULFILLED',
              'ship_to': ('2210 Mission St', 'Apt 3', 'San Francisco', 'CA', '94110', 'US'), 'tracking': None},
    '#1063': {'store': 'forcome.com', 'customer': 'Olivia Turner', 'placed': '08-05 13:30', 'updated': '08-09 16:45',
              'items': [('V2 车载吸尘器', 1)], 'total': 54.99, 'paid': 'PAID', 'fulfilled': 'FULFILLED',
              'ship_to': ('1550 Larimer St', None, 'Denver', 'CO', '80202', 'US'), 'tracking': ('UPS', '1Z9X4E770377712345')},
}
# 第一阶段亚马逊订单镜像的示例（待办 12）：第一阶段工单与台账引用的亚马逊订单，Fake SP-API 回放它们（经夹具）。
# 店铺、站点、下单与最近更新（平台 lastUpdatedTime）、商品行（名称, 数量）、金额（原币, 币种）、履约状态（SP-API 的 fulfillmentStatus）、
# 履约方（MFN 自发货 / AFN 亚马逊配送）、承诺发货与送达（最晚时刻）、收件地址（城市, 州, 邮编, 国家：非受限角色读不到姓名与街道，美国站也读不到邮编）、
# MFN 包裹单号（承运商, 单号；AFN 没有）。customer 只是给人看的对照（非受限角色读不到买家姓名，不进夹具）。
# 113-4567890-1234567、302-8811234-9901122、114-7788990-2233441、204-5566778-9900112 的商品、金额、下单日、单号同 ORDERS
AMAZON_ORDERS_P1 = {
    '113-4567890-1234567': {'store': 'Forcome Direct', 'site': 'US', 'customer': 'Sarah Mitchell', 'placed': '09-03 08:12', 'updated': '09-05 19:40',
                            'items': [('V2 车载吸尘器 黑色', 1)], 'total': (49.99, 'USD'), 'status': 'SHIPPED', 'fulfil': 'MFN',
                            'ship_by': '09-04 23:59', 'deliver_by': '09-09 23:59', 'ship_to': ('Seattle', 'WA', None, 'US'),
                            'tracking': ('UPS', '1Z4R28830358229017')},
    '302-8811234-9901122': {'store': 'Forcome Direct', 'site': 'MX', 'customer': 'Mateo Rivas', 'placed': '08-20 21:05', 'updated': '08-27 15:30',
                            'items': [('车载吸尘器 V2', 1)], 'total': (889.00, 'MXN'), 'status': 'SHIPPED', 'fulfil': 'MFN',
                            'ship_by': '08-21 23:59', 'deliver_by': '08-28 23:59', 'ship_to': ('Monterrey', 'NL', '64000', 'MX'),
                            'tracking': ('Estafeta', '8055123450001')},
    '114-7788990-2233441': {'store': 'Forcome Direct', 'site': 'US', 'customer': 'Ethan Brooks', 'placed': '08-19 10:22', 'updated': '08-23 09:10',
                            'items': [('V2 车载吸尘器', 1)], 'total': (49.99, 'USD'), 'status': 'SHIPPED', 'fulfil': 'AFN',
                            'ship_by': '08-20 23:59', 'deliver_by': '08-23 23:59', 'ship_to': ('Columbus', 'OH', None, 'US'), 'tracking': None},
    '204-5566778-9900112': {'store': 'Forcome Direct', 'site': 'CA', 'customer': 'Oliver Grant', 'placed': '08-20 09:30', 'updated': '08-26 16:20',
                            'items': [('车载吸尘器 V2 黑色', 1)], 'total': (67.99, 'CAD'), 'status': 'SHIPPED', 'fulfil': 'MFN',
                            'ship_by': '08-21 23:59', 'deliver_by': '08-27 23:59', 'ship_to': ('Toronto', 'ON', 'M5V 2T6', 'CA'),
                            'tracking': ('Canada Post', '7316204855219087')},
    '113-2244668-8800997': {'store': 'Forcome Direct', 'site': 'US', 'customer': 'Marcus Lee', 'placed': '08-28 17:45', 'updated': '09-01 10:20',
                            'items': [('V2 车载吸尘器 黑色', 1)], 'total': (49.99, 'USD'), 'status': 'SHIPPED', 'fulfil': 'MFN',
                            'ship_by': '08-29 23:59', 'deliver_by': '09-03 23:59', 'ship_to': ('Chicago', 'IL', None, 'US'),
                            'tracking': ('UPS', '1Z4R28830355508812')},
    '305-1122334-4455667': {'store': 'Forcome Direct', 'site': 'MX', 'customer': 'Diego Salazar', 'placed': '09-02 12:10', 'updated': '09-06 18:35',
                            'items': [('车载吸尘器 V2', 1)], 'total': (889.00, 'MXN'), 'status': 'SHIPPED', 'fulfil': 'MFN',
                            'ship_by': '09-03 23:59', 'deliver_by': '09-10 23:59', 'ship_to': ('Ciudad de México', 'CDMX', '06600', 'MX'),
                            'tracking': ('Estafeta', '8055123450417')},
    '302-4455667-1122334': {'store': 'Forcome Direct', 'site': 'MX', 'customer': 'Sofía Márquez', 'placed': '08-30 19:20', 'updated': '09-05 12:00',
                            'items': [('车载吸尘器 V2', 1)], 'total': (889.00, 'MXN'), 'status': 'SHIPPED', 'fulfil': 'MFN',
                            'ship_by': '08-31 23:59', 'deliver_by': '09-07 23:59', 'ship_to': ('Guadalajara', 'JAL', '44100', 'MX'),
                            'tracking': ('Estafeta', '8055123450288')},
    '113-3344556-6677889': {'store': 'Forcome Direct', 'site': 'US', 'customer': 'Noah Kim', 'placed': '08-24 11:00', 'updated': '08-29 15:15',
                            'items': [('V2 车载吸尘器', 1)], 'total': (49.99, 'USD'), 'status': 'SHIPPED', 'fulfil': 'AFN',
                            'ship_by': '08-25 23:59', 'deliver_by': '08-28 23:59', 'ship_to': ('Denver', 'CO', None, 'US'), 'tracking': None},
    '113-6677001-2233445': {'store': 'Forcome Direct', 'site': 'US', 'customer': 'Hannah Ross', 'placed': '09-02 08:40', 'updated': '09-05 10:30',
                            'items': [('V2 车载吸尘器 白色', 1)], 'total': (49.99, 'USD'), 'status': 'SHIPPED', 'fulfil': 'MFN',
                            'ship_by': '09-03 23:59', 'deliver_by': '09-08 23:59', 'ship_to': ('Boston', 'MA', None, 'US'),
                            'tracking': ('UPS', '1Z4R28830370012345')},
    '111-2233445-5566778': {'store': 'Forcome Auto', 'site': 'US', 'customer': 'Laura Bennett', 'placed': '09-01 14:30', 'updated': '09-04 11:05',
                            'items': [('V2 车载吸尘器 灰色', 1)], 'total': (59.99, 'USD'), 'status': 'SHIPPED', 'fulfil': 'MFN',
                            'ship_by': '09-02 23:59', 'deliver_by': '09-07 23:59', 'ship_to': ('Atlanta', 'GA', None, 'US'),
                            'tracking': ('UPS', '1Z4R28830361110245')},
    '113-5566112-7788990': {'store': 'Forcome Auto', 'site': 'US', 'customer': 'James Walker', 'placed': '09-06 20:15', 'updated': '09-08 13:40',
                            'items': [('V2 车载吸尘器 灰色', 1)], 'total': (59.99, 'USD'), 'status': 'SHIPPED', 'fulfil': 'MFN',
                            'ship_by': '09-07 23:59', 'deliver_by': '09-12 23:59', 'ship_to': ('Phoenix', 'AZ', None, 'US'),
                            'tracking': ('UPS', '1Z4R28830366677120')},
    '113-9988776-5544332': {'store': 'Forcome Auto', 'site': 'US', 'customer': 'Marcus Lee', 'placed': '09-04 09:55', 'updated': '09-07 16:10',
                            'items': [('V2 车载吸尘器 灰色', 1)], 'total': (59.99, 'USD'), 'status': 'SHIPPED', 'fulfil': 'MFN',
                            'ship_by': '09-05 23:59', 'deliver_by': '09-10 23:59', 'ship_to': ('Chicago', 'IL', None, 'US'),
                            'tracking': ('UPS', '1Z4R28830369981234')},
}
# 物流轨迹的示例（第 17 张，Fake 17TRACK 回放，经夹具）：单号 → 承运商、轨迹事件（时间, 描述, 地点, 17TRACK 事件阶段，从旧到新）、
# 承运商预计送达（起, 止；没有为 None）。注册仍由系统按需发起（来信关联到订单、打开订单卡时，协调者 2026-12-06 定 Q1）。
# 原型 Main 订单卡「最后扫描 09-05 Louisville, KY」与依据芯片「17TRACK · 09-10 15:58 查询 · 最后扫描 09-05 Louisville, KY」；
# TicketEscalated 订单卡折叠摘要「MX$889.00 · 08-27 签收」。亚马逊订单的「预计送达」取平台承诺送达（Q2），这里的承运商预计送达只进事实
TRACKING_P2 = {
    '1Z4R28830358229017': {'carrier': 'UPS', 'estimate': None, 'events': [
        ('09-04 18:20', 'Shipper created a label, UPS has not received the package yet', 'Ontario, CA', 'InfoReceived'),
        ('09-04 21:45', 'Pickup Scan', 'Ontario, CA', 'PickedUp'),
        ('09-05 14:10', 'Arrived at Facility', 'Louisville, KY', 'Arrival'),
        ('09-05 19:35', 'Departed from Facility', 'Louisville, KY', 'Departure')]},
    '8055123450001': {'carrier': 'Estafeta', 'estimate': ('08-27 00:00', '08-28 23:59'), 'events': [
        ('08-22 10:05', 'Envío recolectado', 'Ciudad de México, CDMX', 'PickedUp'),
        ('08-24 07:40', 'En tránsito', 'Querétaro, QRO', 'Departure'),
        ('08-26 09:15', 'En ruta de entrega', 'Monterrey, NL', 'OutForDelivery'),
        ('08-27 13:05', 'Entregado', 'Monterrey, NL', 'Delivered')]},
}
# 生产厂报价（StatesFactory F3、F7、F9 用的「提交后」画面；S-20260911-0019 在演示时刻 NOW 仍为待报价）
QUOTES = {
    'S-20260911-0019': {'product': 5.20, 'freight': 12.80, 'carrier': '云途专线', 'ship_date': '2026-09-14', 'at': '10:22',
                        'memo': '批次号 HS-2608，现货。'},
}
# 报价参考（P21 ✦ 参考行，仅参考，仍由对接人填写）：该配件近 3 次报价（每根，USD）与寄往各国的运费区间
QUOTE_REF = {'FC-V2-HS02': {'unit': (2.40, 2.70), 'freight': {'MX': (11.90, 13.60)}}}
INVENTORY = {  # 易仓 US 库存（经积加查询时刻）
    ('FC-V2-CB01', '09-11 10:05'): 12,
    ('FC-V2-DC01', '09-10 09:20'): 8,
}
AI_CONFIDENCE = {'S-20260911-0022': '88%'}  # P08 责任建议置信度
# AI 内容的「生成时间 · 依据」（R-AI-01），均早于演示时刻 NOW；键为页面位置
AI_MADE = {
    'P08_preselect': '10:06 生成 · 依据来信、积加订单与「充电线不充电排查」',    # S-20260911-0022 10:05 创建后
    'P12_basis': '09-11 09:02 生成 · 依据本单沟通与 S-20260908-0015',  # S-20260903-0012 升级后商定依据
    'P21_quote_ref': '08:50 生成 · 依据近 3 次报价与运费记录',                  # 询价单 08:50 派发时
    'P13_backfill': '10:16 生成 · 依据积加易仓出库单',                           # 积加最近同步 10:16（CHANNEL_SYNC）
    'K13_draft': '09-07 09:30 · 依据 2 条缺口来信与「FBM 补发标准」',              # K13 第一簇：每周一聚类后系统自动起草（v2.50）
}
HISTORY_APPROVALS = {'S-20260905-0014': 'AP-20260905-002', 'S-20260910-0017': 'AP-20260910-003', 'S-20260902-0011': 'AP-20260902-004'}
# P07「已等」离时限远近：未列出的为常规；S-20260903-0012 升级后商定时限 09-14 周一 09:00，剩不到 1 个工作日（黄）
AS_WAIT_LEVEL = {'S-20260903-0012': 'warning'}
# P12 商定依据的 AI 草稿（依据本单沟通 + 相近单据的协商结论）
NEGO_AI_BASIS = {'S-20260903-0012': '保修期内失效，但电池出厂到签收已 9 个月，有库存老化因素；参照 S-20260908-0015（同为电池寄配件，责任「其他」，按三组均 FSH 50 / 工厂 50 结案），建议三组均 FSH 50 / 工厂 50。'}
# P13「待回填」预填：这些单的快递单号没有自动回写（易仓回传延迟），积加出库单里已有单号（即 AFTERSALES 的 tracking），台账给出核对补登建议
LEDGER_BACKFILL = ['S-20260909-0016']


# ---------------------------------------------------------------- 计算函数
def total(a):
    return round(sum(x or 0 for x in (a['product'], a['freight'], a['comp'], a['other'])), 2)


def _parts(a):
    """三组费用：产品成本 / 快递物流 / 其他费用（额外赔偿 + 其他）。"""
    return {'product': a['product'] or 0, 'freight': a['freight'] or 0, 'other': (a['comp'] or 0) + (a['other'] or 0)}


def factory_share(a):
    p, r = _parts(a), a['ratios']
    return round(sum(p[k] * r[k][1] / 100.0 for k in p), 2)


def fsh_share(a):
    """R-AS-08：工厂承担逐行四舍五入到分，FSH 承担 = 该行费用合计 − 工厂承担。"""
    return round(total(a) - factory_share(a), 2)


def ratio_uniform(r):
    """三组费用比例相同时返回该比例，否则返回 None（台账、卡片按「按费用项」显示）。"""
    v = set(r.values())
    return v.pop() if len(v) == 1 else None


def ledger_totals():
    rows = [a for a in AFTERSALES if a['status'] != '待确认']
    return {
        'count': len(rows),
        'product': round(sum(a['product'] or 0 for a in rows), 2),
        'freight': round(sum(a['freight'] or 0 for a in rows), 2),
        'comp': round(sum(a['comp'] or 0 for a in rows), 2),
        'other': round(sum(a['other'] or 0 for a in rows), 2),
        'fsh': round(sum(fsh_share(a) for a in rows), 2),
        'factory': round(sum(factory_share(a) for a in rows), 2),
        'settled': round(sum(factory_share(a) for a in rows if a['settle'] == '已结算'), 2),
        'pending': round(sum(factory_share(a) for a in rows if a['settle'] == '待结算'), 2),
        'undecided': round(sum(factory_share(a) for a in rows if a['settle'] == '未定'), 2),
    }


def factory_totals(code):
    """某生产厂的工厂承担：已结算 / 待结算 / 未定。"""
    rows = [a for a in AFTERSALES if a['status'] != '待确认' and a.get('factory') == code]
    f = lambda st: round(sum(factory_share(a) for a in rows if a['settle'] == st), 2)
    return {'factory': round(sum(factory_share(a) for a in rows), 2), 'settled': f('已结算'), 'pending': f('待结算'), 'undecided': f('未定'), 'count': len(rows)}


def settle_counts():
    """内部结算（P14）各组单数：有生产厂承担的单按结算状态计数。"""
    rows = [a for a in AFTERSALES if a['status'] != '待确认' and a['settle'] != '不适用']
    c = lambda st: sum(1 for a in rows if a['settle'] == st)
    return {'all': len(rows), 'settled': c('已结算'), 'pending': c('待结算'), 'undecided': c('未定')}


CLOSED = ('已关闭', '已合并')


def merge_candidates(no):
    """R-TK-04：同店铺、同客户的其他未关闭工单（合并候选）。为空时「合并」按钮置灰。"""
    t = [x for x in TICKETS if x['no'] == no][0]
    return [x['no'] for x in TICKETS if x['no'] != no and x['store'] == t['store'] and x['customer'] == t['customer'] and x['status'] not in CLOSED]


def _sla_minutes(t):
    import re
    m = re.match(r'(\d+)h (\d+)m', t.get('sla_left', ''))
    return int(m.group(1)) * 60 + int(m.group(2)) if m else None


def ticket_counts():
    """P04 指标卡：未关闭、待审草稿（其中未分配）、2 小时内到期（按渠道 / 内部目标）、转人工（按风险信号）。"""
    open_ = [t for t in TICKETS if t['status'] not in ('已解决',) + CLOSED]
    drafts = [t for t in TICKETS if t['status'] == '待审草稿']
    due = [t for t in open_ if _sla_minutes(t) is not None and _sla_minutes(t) <= 120]
    esc = [t for t in TICKETS if t['status'] == '转人工']
    return {'open': len(open_), 'drafts': len(drafts), 'drafts_unassigned': sum(1 for t in drafts if t['owner'] == '未分配'),
            'due2h': len(due), 'due2h_amazon': sum(1 for t in due if t['channel'] == '亚马逊' and not t.get('sla_kind')),
            'due2h_internal': sum(1 for t in due if t.get('sla_kind') == '内部目标'),
            'escalated': len(esc), 'esc_platform': sum(1 for t in esc if t.get('reason', '').startswith('平台风险'))}


def money(x):
    if x is None:
        return '待报价'
    return '$%s' % format(x, ',.2f')


# ---------------------------------------------------------------- 导航角标（只统计需要该用户处理的）
# 收件箱 = 当前店铺范围内团队队列的待审草稿 + 转人工，只对坐席、客服主管显示；
# 审批 = 待我审批（售后负责人只计只含动作的单）+ 待我执行的人工操作清单。
BADGES = {
    'liting':   {'收件箱': 4},
    'chenchen': {'收件箱': 4},
    'zhoumin':  {'收件箱': 4, '审批': 4},
    'wanglei':  {'售后': 2, '审批': 1},
    'zhaoqian': {},
    'liuyang':  {},
}
# 收件箱队列计数（团队队列，全部店铺）
QUEUE_COUNTS = {'待审草稿': 3, '转人工': 1, '待审批': 2, '等待中': 4, '全部': 10}

# ---------------------------------------------------------------- 收件箱队列与工单列表顺序
# 收件箱左栏「全部」分段的行顺序（prd_c P01：按 SLA 剩余升序，无 SLA 的按到达时间）
INBOX_QUEUE_ORDER = ['T-20260902-0071', 'T-20260910-0176', 'T-20260910-0192', 'T-20260910-0195', 'T-20260911-0031',
                     'T-20260910-0170', 'T-20260911-0035', 'T-20260910-0201', 'T-20260910-0188', 'T-20260909-0128']
# 默认分段「需处理」= 待审草稿 + 转人工（按 SLA 升序）；计数由 QUEUE_COUNTS 推出
INBOX_NEED_ORDER = [n for n in INBOX_QUEUE_ORDER if {t['no']: t for t in TICKETS}[n]['status'] in ('待审草稿', '转人工')]
INBOX_SEG_COUNTS = dict(QUEUE_COUNTS, 需处理=QUEUE_COUNTS['待审草稿'] + QUEUE_COUNTS['转人工'])
# P04 工单列表的默认排序沿用第一阶段写法（v2.32，票 06 ②）：已超时在前，其后按 SLA 剩余升序；没有计时中 SLA 的未关闭工单 → 已解决 → 已关闭，
# 组内按最近来信倒序
def _p04_key(t):
    m = _sla_minutes(t)
    if t['sla_left'].startswith('已超时'):
        return (0, 0)
    if m is not None:
        return (1, m)
    last = int(t['last_in'].replace('-', '').replace(' ', '').replace(':', ''))  # MMDDHHMM
    return ({'已解决': 3, '已关闭': 4}.get(t['status'], 2), -last)


TICKET_LIST_ORDER = [t['no'] for t in sorted(TICKETS, key=_p04_key)]


def owner_load():
    """P04「推荐负责人」：各负责人当前负载（未关闭、已分配的工单数），按 TICKETS 顺序计。"""
    out = {}
    for t in TICKETS:
        if t['status'] not in ('已解决',) + CLOSED and t['owner'] != '未分配':
            out[t['owner']] = out.get(t['owner'], 0) + 1
    return out

# ---------------------------------------------------------------- 草稿与回复正文
DRAFTS = {
    'sarah_A': ("Hi Sarah,\n\nI'm sorry the tracking has been stuck. UPS shows order 113-4567890-1234567 left the Louisville hub on Sep 5 "
                "with no scan since, which usually means a delay rather than a loss.\n\nSince you need it before Tuesday, we won't wait on the "
                "carrier: a replacement ships Friday, Sep 11 via UPS Next Day Air at no cost to you and arrives Monday, Sep 14. We're also "
                "opening a trace with UPS on the original package.\n\nBest regards,\nForcome Support"),
    'sarah_B': ("Hi Sarah,\n\nI'm sorry the tracking has been stuck. We're opening a trace with UPS on order 113-4567890-1234567 "
                "and we'll get back to you with the next step.\n\nBest regards,\nForcome Support"),
    'sarah_C': ("Hi Sarah,\n\nI'm sorry for the delay. While we trace the package with UPS, we're refunding your shipping cost. "
                "If it still hasn't arrived by Tuesday, just reply to this message and we'll take it from there.\n\nBest regards,\nForcome Support"),
    'olivia_A': ("Hi Olivia,\n\nThanks for the details. A drop in suction after a few weeks is almost always a clogged filter rather than a fault, "
                 "so let's try this first:"),
    'olivia_steps': ['Twist the dust cup off and pull the HEPA filter straight out.',
                     'Tap out the dust, rinse under cold water, and let it dry for 24 hours.',
                     'Check that the rubber seal on the cup sits flat, then reassemble.'],
    'olivia_end': ("If suction is still weak after the filter is fully dry, just reply to this email and we'll look at the next step together."
                   "\n\nBest regards,\nForcome Support"),
    'mateo_in_es': ("El aspirador dejó de funcionar en menos de una semana. Me prometieron una batería de repuesto y lleva más de una "
                    "semana sin llegar. Quiero que me devuelvan mi dinero; si no, voy a dejar una reseña negativa."),
    'mateo_in_zh': '机器用了不到一周就不工作了。之前答应给我补发电池，一个多星期了还没到。我要退款，否则我会留差评。',
    'mateo_progress_zh': 'Rivas 先生您好，您的退款申请我们已经受理，会尽快给您明确答复。补发的电池仍在运输途中。',
    'mateo_progress_es': ('Estimado Sr. Rivas: hemos recibido su solicitud de reembolso y le daremos una respuesta definitiva lo antes '
                          'posible. La batería de repuesto sigue en camino.'),
    'mateo_bound_es': ('Estimado Sr. Rivas: lamentamos mucho lo ocurrido. Le reembolsaremos el importe completo de MX$889.00. '
                       'Puede quedarse con la batería de repuesto, no es necesario devolverla.'),
    'mateo_bound_zh': 'Rivas 先生您好，非常抱歉。我们会为您全额退款 MX$889.00。补发的电池您可以留用，无需退回。',
    'marcus_bound': ("Hi Marcus, sorry about the wrong color. We're sending the black V2 today via UPS Ground, arriving in 3-5 business days. "
                     "Please keep the grey unit, no return needed."),
    'priya_address_old': '2210 Mission St, Apt 3, San Francisco, CA 94110',  # 与 PRIYA_ADDRESS_DIFF 一致
    'priya_address_new': '1450 Market St, Apt 1104, San Francisco, CA 94103',
    # StatesInbox I7 草稿失效：旧稿（A 版）承诺句、坐席在旧稿里加的一句、新来信后重新生成的新稿
    'sarah_A_stale': ("Since you need it before Tuesday, we won't wait on the carrier: a replacement ships Friday, Sep 11 via UPS Next Day Air "
                      "and arrives Monday, Sep 14."),
    'sarah_edit': "You'll get the new tracking number by email tonight.",
    'sarah_new': 'Thanks for checking in, Sarah. Your replacement ships today via UPS Next Day Air and arrives Monday, Sep 14, before your Tuesday trip.',
}

# ---------------------------------------------------------------- 票 20（D-37）收件箱 AI 状态小样的示例数据（StatesInboxAI I26 起）
# A 版正文的中文对照（草稿正文「并排 / 译文」，只读；✦ 生成时间 · 依据）
DRAFTS_ZH = {
    'sarah_A': ('Sarah 您好：\n\n很抱歉物流一直没有更新。UPS 显示订单 113-4567890-1234567 于 9 月 5 日离开路易斯维尔转运中心后再无扫描，'
                '这通常是延误而不是丢件。\n\n既然您周二前要用，我们不等承运商了：补发的包裹 9 月 11 日（周五）走 UPS 次日达免费寄出，'
                '9 月 14 日（周一）送到。原包裹我们也会向 UPS 发起查件。\n\nForcome 客服'),
}
# 「换一版」带指令、流式生成中的 D 版（I3）：已出现的前两段
SARAH_D_STREAM = {'ask': '语气再软一点，别写具体到货日期', 'at': '10:21',
                  'done': ["Hi Sarah,", "I'm so sorry about the wait, and I know how stressful this is right before a trip. UPS shows your package "
                           "left the Louisville hub on Sep 5 with no scan since, which usually means a delay rather than a loss."],
                  'typing': 'Since you need it before Tuesday, we'}
# 坐席纠正意图（I26 ③）：模型判「购买咨询」，坐席改为「产品咨询」；纠正值存在来信上，保留模型原值，记审计
INTENT_FIX_DEMO = {'ticket': 'T-20260910-0176', 'model': '购买咨询', 'fixed': '产品咨询', 'by': '李婷', 'at': '09:58', 'gen': '09-10 11:49',
                   'quote': 'Does the V2 fit a Tesla Model Y 12V socket?'}
# 自动发送排队与截下、抽检（I28）：订单查询已放开（试运行 50%），James Walker 的来信落在自动发送一侧
AUTO_SEND_DEMO = {'no': 'T-20260911-0042', 'customer': 'James Walker', 'store': 'Forcome Direct', 'channel': '亚马逊', 'site': 'US',
                  'intent': '订单查询', 'subject': 'When will my order arrive?', 'in_at': '10:31', 'queued_at': '10:32', 'send_at': '10:42',
                  'reply': ("Hi James,\n\nThanks for checking in. Your order 113-2290871-5531200 shipped on Sep 9 with UPS (1Z4R28830359917705) "
                            "and is on schedule for delivery on Monday, Sep 14.\n\nBest regards,\nForcome Direct Support"),
                  'sent_at': '09-11 10:42', 'sample_why': '随机', 'pending': 5}  # ②③ 为次日早上的抽检，发出时刻带日期（修-B14）
# 单号回传事件（I33 ①）：售后单 S-20260911-0023 的生产厂直寄单号回传后，✦ 起草回复进待审草稿
TRACKING_BACK_DEMO = {'ticket': 'T-20260911-0031', 'aftersale': 'S-20260911-0023', 'tracking': 'YT2609110488213', 'carrier': '云途',
                      'at': '10:12', 'by': '生产厂 FQD'}
# 被规则归档的来信（I33 ②）：平台通知、营销与垃圾不建工单，可在「已归档来信」查看并一键恢复成工单
ARCHIVED_MAIL = [('Amazon Seller Notifications', 'Your listing B0C9X… has been updated', '平台通知', '09-11 10:02'),
                 ('Shopify', 'Your weekly store report', '平台通知', '09-11 08:00'),
                 ('deals@promo-boost.io', 'Boost your Amazon ranking in 7 days', '营销与垃圾', '09-11 07:41'),
                 ("Kevin O'Neil", 'Re: Your order is on the way', '平台通知', '09-11 07:15')]  # 最后一封为误判：客户回复了平台通知邮件


# ---------------------------------------------------------------- 客户来信正文（收件箱中栏）
MSG_IN = {
    'sarah_en': ("Hi, I ordered the car vacuum on Sep 3 and tracking hasn't updated since Sep 5. It was due yesterday. "
                 "Is the package lost? I need it before my road trip next Tuesday. Order 113-4567890-1234567."),
    'sarah_zh': '你好，我 9 月 3 日买了车载吸尘器，物流从 9 月 5 日起就没更新，本应昨天送到。包裹丢了吗？下周二自驾出行前我一定要用上。订单 113-4567890-1234567。',
    'sarah_followup': 'Any update on this? I leave Tuesday morning and really need it before then.',  # 10:18 新来信（StatesInbox I7）
    'olivia_en': ("Hi, my V2 worked great at first, but after a few weeks the suction got really weak. I empty the dust cup after "
                  "every use. Is something broken? Order #1063."),
}

# ---------------------------------------------------------------- AI 草稿头部：推荐理由与依据（票 20）
# 置信度（R-SD-05：依据齐全度 × 采纳率因子 × 一致性系数，票 16 技术口径）只用于发送方式判定与知识缺口，界面不显示百分比
# （验收标准 3：不显示坐席没法据以行动的数字）；AI 没把握时在草稿卡上写缺什么、下一步点什么（StatesInbox I30）。
# facts：事实依据芯片（16-10，放在知识依据前）：(芯片文字, 图标, 悬停说明, 正文里引用它的句子)；悬停芯片时高亮正文对应句子与右栏订单卡对应行
# knowledge：知识依据芯片 (文字, 图标)
OLIVIA_VERSIONS = [('A', 'A 先排查'), ('B', 'B 要照片或视频'), ('C', 'C 转售后确认')]  # 16-8：产品故障意图三版
DRAFT_AI = {
    'T-20260910-0192': {'reason': '客户 9 月 15 日（周二）前要用，UPS 已 6 天无扫描，查件来不及，先补发', 'basis': '物流停滞流程 · FBM 补发标准',
                        'meta': '09-10 16:01 生成 · 依据 订单、物流与 3 条知识',
                        'facts': [('订单 · 平台镜像', 'box', '订单 113-4567890-1234567 · 平台订单镜像 · 09-10 16:00 读取', 'order 113-4567890-1234567'),
                                  ('物流 · 09-05 起无扫描', 'truck', '17TRACK · 09-10 15:58 查询 · 最后扫描 09-05 Louisville, KY',
                                   'left the Louisville hub on Sep 5 with no scan since')],
                        'knowledge': [('物流停滞流程', 'book'), ('FBM 补发标准', 'book'), ('T-20260614-0117', 'history')]},  # 知识芯片写短名，悬停与点开看全称（政策 · 物流停滞或超预计送达处理流程 等）
    'T-20260911-0031': {'reason': '症状是「几周后吸力变弱」，排查树首步即清洁滤芯，多数可自行解决；两轮仍未解决再转售后确认',
                        'meta': '09-11 09:13 生成 · 依据 订单与 3 条知识',
                        'facts': [('订单 #1063', 'box', 'Shopify 订单镜像 · 09-11 09:12 读取 · 08-05 下单，已购买 37 天，保修期内', 'under warranty')],
                        'knowledge': [('排查树 · 吸力下降 → 清洁滤芯', 'book'), ('产品事实 · V2 保修 12 个月', 'book'), ('素材库 · IMG-V2-014', 'image')]},
}

# ---------------------------------------------------------------- ✦ AI 分析卡（P01–P03 右栏通用，放在「工单信息」之后，票 16 的 16-9、票 18 的 18-10）
# intent：主意图的依据（原文片段，主意图本身在标题区）；secondary：次意图与原文片段（没有写「无」）；risk：(结论, 原文片段, 命中来源)；
# urgency：(高 / 中 / 低, 截止日期, 原文片段)——由代码按客户写明的截止日期算（≤ 7 个自然日为高，D-37）；send：(发送方式, 判定理由)
AI_ANALYSIS = {
    'T-20260910-0192': {'meta': '09-10 16:00 · 依据来信与订单', 'intent': '「Is the package lost?」',
                        'secondary': '无', 'sentiment': '负面', 'risk': ('未命中', None, '关键词规则与模型'),
                        'urgency': ('高', '09-15（周二）前', 'before my road trip next Tuesday'), 'lang': '英语',
                        'send': ('待审草稿', '「未收到与异常」未放开自动发送；A 版承诺补发，审阅后提交审批。')},
    'T-20260911-0031': {'meta': '09-11 09:12 · 依据来信与订单', 'intent': '「after a few weeks the suction got really weak」',
                        'secondary': '无', 'sentiment': '中性', 'risk': ('未命中', None, '关键词规则与模型'),
                        'urgency': ('低', '没写期限', None), 'lang': '英语',
                        'send': ('待审草稿', '「产品故障与使用问题」未放开自动发送；A 版只有排查步骤，没有审批项，审阅后直接发送。')},
    'T-20260902-0071': {'meta': '09-10 11:15 · 依据来信与售后单', 'intent': '「Quiero que me devuelvan mi dinero」',
                        'secondary': '未收到与异常 ·「lleva más de una semana sin llegar」', 'sentiment': '负面',
                        'risk': ('平台风险 · 差评威胁', 'dejar una reseña negativa', '关键词规则与模型 · 11:15'),
                        'urgency': ('低', '没写期限', None), 'lang': '西班牙语 · usted 敬语',
                        'send': ('转人工', '命中平台风险（硬规则）；已预先起草参考草稿，标「风险工单 · 仅供参考」，永不自动发送。')},
}

# ---------------------------------------------------------------- 客户档案：Sarah Mitchell
SARAH = {
    'identities': [('亚马逊 US · Forcome Direct', 's.mitchell.4h2k@marketplace.amazon.com', '主身份'),
                   ('Shopify · forcome.com', 'sarah.m@example.com', '2026-06-18 李婷确认合并：同名、同收货地址')],
    'orders': [('113-4567890-1234567', '亚马逊 US · Forcome Direct', '2026-09-03', 'V2 黑色 ×1', 49.99, '已发货 · 超预计送达'),
               ('112-7788001-3344556', '亚马逊 US · Forcome Direct', '2026-06-10', 'V2 黑色 ×1', 49.99, '已签收'),
               ('#0988', 'Shopify · forcome.com', '2026-05-02', 'V2 白色 ×1', 48.99, '已签收')],
    'spend': 148.97,
    'tickets': [('T-20260910-0192', '未收到与异常', '待审草稿', '09-10'), ('T-20260614-0117', '订单查询', '已关闭', '06-14')],
    'summary': '3 笔订单，2 张工单。6 月问过一次物流进度，此前无投诉、无退款。这次是第一次负面来信，原因是包裹停滞且有明确用车期限。',
    'summary_short': '3 笔订单、2 张工单，此前无投诉、无退款。这次是第一次负面来信。',  # 收件箱右栏用的短版
    'summary_basis': '09-10 16:01 生成 · 依据 3 笔订单与 2 张工单',
}
# 订单 → 关联工单（P06 订单卡；06-10 那笔对应 06-14 的物流查询工单；Shopify #0988 无工单）
ORDER_TICKET = {'113-4567890-1234567': 'T-20260910-0192', '112-7788001-3344556': 'T-20260614-0117'}

# ---------------------------------------------------------------- 客户卡：Olivia Turner（P02）、Mateo Rivas（P03）
OLIVIA = {'email': 'olivia.turner@example.com',
          'summary': 'forcome.com 客户，1 笔订单 #1063（08-05，$54.99，保修期内）。首次来信，无投诉、无退款记录。',
          'summary_basis': '09-11 09:13 生成 · 依据 1 笔订单与 1 张工单'}
MATEO = {'email': 'mateo.r.8k3p@marketplace.amazon.com.mx',
         'summary': '亚马逊 MX 客户，1 笔订单 MX$889.00（≈ $49.39）。09-02 首次来信反映机器不工作，已补发电池；本次在我方答应补发后再次来信，要求退款并威胁差评。',
         'summary_basis': '09-10 11:16 生成 · 依据 1 笔订单与 2 封来信'}

# ---------------------------------------------------------------- 未归属店铺队列（StatesInbox I14）：收件地址或卖家 ID 未登记的来信与 AI 推荐店铺
# mailbox：信实际落在哪个同步的店铺邮箱（未登记的地址是它的别名或转发；第一期实现的 Fake Gmail 回放用，待办 15）；
# to_hdr 为识别依据取自的头字段：Delivered-To 是 Gmail 写的实际投递地址，写 To 的那封没有 Delivered-To 头
UNASSIGNED_MAIL = [
    {'customer': 'Tom Harris', 'subject': 'Where is my order? Tracking says delivered.', 'source': '买家消息 · amz-ca2@forcome.com 未登记',
     'store': 'Forcome Direct CA', 'basis': '收件地址前缀 amz-、买家历史订单', 'at': '10:02', 'sla': '23h 42m',
     'to': 'amz-ca2@forcome.com', 'to_hdr': 'Delivered-To', 'from_domain': 'marketplace.amazon.ca', 'sla_kind': '亚马逊 24 小时',
     'mailbox': 'amz-direct@forcome.com'},
    {'customer': 'Lucía Herrera', 'subject': 'El filtro no encaja en mi aspiradora.', 'source': '邮件 · info@forcome.mx 未登记',
     'store': 'forcome.mx', 'basis': '收件地址域名、买家历史订单', 'at': '09:47', 'sla': '23h 27m · 内部',
     'to': 'info@forcome.mx', 'to_hdr': 'To', 'from_domain': 'gmail.com', 'sla_kind': '内部目标 24 小时',
     'mailbox': 'support@forcome.mx'},
]

# ---------------------------------------------------------------- 知识库示例
KB = [
    ('物流停滞或超预计送达处理流程', '政策规则', '全部店铺', '英 · 西', '全部', '周敏', '2026-12-31', 64, '有效'),
    ('FBM 补发标准', '政策规则', '亚马逊店铺', '英 · 西', '亚马逊', '周敏', '2026-12-31', 41, '有效'),
    ('延误补偿规则', '政策规则', 'forcome.com（覆盖）', '英', '邮件', '周敏', '2026-10-31', 12, '有效'),
    ('吸力下降排查', '故障排查树', '全部店铺', '英 · 西', '全部', '王磊', '2027-03-31', 88, '有效'),
    ('充电线不充电排查', '故障排查树', '全部店铺', '英 · 西', '全部', '王磊', '2027-03-31', 23, '有效'),
    ('V2 规格与兼容车型', '产品事实表', '全部店铺', '英 · 西', '全部', '赵倩', '2027-06-30', 57, '有效'),
    ('进展回复模板 · 西班牙语', '模板与素材', 'Forcome Direct', '西', '亚马逊', '赵倩', '2026-12-31', 19, '有效'),
    ('拆下并清洗 HEPA 滤芯（图）', '模板与素材', '全部店铺', '英 · 西', '邮件', '赵倩', '2027-03-31', 15, '有效'),
    ('Q3 促销运费政策', '政策规则', '全部店铺', '英', '全部', '周敏', '2026-09-15', 9, '即将过期'),
]
KB_COUNTS = {'产品事实表': 42, '政策规则': 36, '故障排查树': 12, '模板与素材': 118, '沉淀问答': 64, '待审核': 4, '知识缺口': 5}
# 条目的适用意图（19-10，多选，默认全部意图）：P16 预览与编辑抽屉显示；没列的为全部意图
KB_INTENTS = {'物流停滞或超预计送达处理流程': ['未收到与异常'], 'FBM 补发标准': ['未收到与异常', '到货问题'], '吸力下降排查': ['产品故障与使用问题']}
# 条目的正文、更新日与版本（合并期待办 20：示例数据灌库用；P16 预览的正文摘要即第一条的正文）。标题 → (正文, 更新日, 版本)
KB_BODIES = {
    '物流停滞或超预计送达处理流程': ('轨迹停滞满 5 天，或已超过预计送达日期，视为物流异常。\n先向承运商发起查件，并告知客户预计答复时间。\n客户有明确用车期限，或停滞超过 7 天：补发，报备快递费用。\n亚马逊 FBM 订单按「FBM 补发标准」选承运方式。', '08-28', 3),
    'FBM 补发标准': ('适用于亚马逊 FBM 订单的丢件、物流停滞与到货破损。\n补发同款 1 件，快递费用按报备规则报备。\n客户有明确用车期限的，选能赶上期限的承运方式；没有的用平邮。\n同一单要第二次补发，先由客服主管审核。', '08-26', 2),
    '延误补偿规则': ('只适用于 forcome.com 的订单。\n超过预计送达 7 天仍未送达：补偿运费全额。\n不满 7 天：致歉并说明进度，不补偿。\n货款不在本规则内，按退款流程处理。', '08-20', 2),
    '吸力下降排查': ('第 1 步：倒空集尘杯，确认卡扣扣紧。\n第 2 步：取下 HEPA 滤芯，用冷水冲洗，晾干 24 小时再装回。\n第 3 步：检查软管接口是否松脱、有无堵塞。\n两轮仍未解决：转售后确认。\n适用型号：V2。', '08-25', 4),
    '充电线不充电排查': ('第 1 步：换一个 12V 插座再试。\n第 2 步：拧开点烟器插头，检查 10A 保险丝。\n第 3 步：换用其他 USB-C 线测试；其他线能充说明原装线故障，按保修寄新线。\n两轮仍未解决：转售后确认。', '08-22', 2),
    'V2 规格与兼容车型': ('车载 12V 点烟器插座通用，功率不超过 120W；线长 5 米。不适用于 24V 货车插座以外的情况请咨询客服。', '08-18', 3),
    '进展回复模板 · 西班牙语': ('Estimado/a {客户名}: gracias por su paciencia. Hemos recibido su mensaje sobre el pedido {订单号} y ya lo estamos revisando. Le informaremos del siguiente paso lo antes posible.', '08-15', 1),
    '拆下并清洗 HEPA 滤芯（图）': ('素材 IMG-V2-014，4 步，邮件用图文版。\n1. Twist the dust cup counterclockwise and lift it off.\n2. Pull the HEPA filter straight out.\n3. Rinse it under cold water. No soap.\n4. Air-dry for 24 hours before refitting.', '08-12', 1),
    'Q3 促销运费政策': ('2026 年第三季度促销期内（2026-07-01 至 2026-09-15）下的订单免运费。\n客户取消或退货时，不从退款里扣运费。\n促销期外的订单按各店铺的运费标准。', '08-10', 1),
}
# 待审核（19-2，P16 摘要卡与 StatesAdmin K12 共用）：收三类，每条带来源标签——FAQ 候选（坐席标记或系统提议，19-9）、✦ 缺口起草（R-KB-04）、✦ 种子起草（19-12：上线前从真实邮箱回放的来信与回信起草，负责人 2026-12-04 同意回放）；
# 按 19-1 分派审核人，每人默认只看分给自己的（本例为赵倩视角）：(问题或条目标题, 来源标签, 来源, 提交人 · 日期)
KB_REVIEW = [('充电线不充电：先换插座、查保险丝，再换线测试', 'FAQ 候选', 'T-20260904-0098', '李婷 · 09-10'),
             ('HEPA 滤芯多久更换一次', 'FAQ 候选 · 系统提议', 'T-20260909-0131', '系统 · 09-09'),
             ('V2 与 Tesla Model Y 12V 插座的兼容说明', '✦ 缺口起草', '缺口「V2 与 Model Y 12V 插座兼容」', '✦ 09-07'),
             ('HEPA 滤芯与充电线怎么单买', '✦ 种子起草', '回放 · 来信 23 封与回信', '✦ 09-08')]
# 知识缺口按问题聚类（4 个缺口聚成 3 簇，页签计数 KB_COUNTS['知识缺口'] 由此推出；P16 摘要卡与 StatesAdmin K13 共用）：(簇名, 站点, 语言, [(问题, 来源工单, 原因, 最近)])
KB_GAP_CLUSTERS = [
    ('墨西哥站电池运输限制', 'MX', '西语', [
        ('¿Por qué la batería de repuesto tarda tanto en llegar?', 'T-20260905-0102', '转人工 · AI 知识不足', '09-05'),
        ('La batería quedó retenida en aduana, ¿qué hago?', 'T-20260903-0089', '置信度低于 60%', '09-03')]),
    ('V2 与 Model Y 12V 插座兼容', 'US', '英语', [
        ('Does the V2 fit the 12V socket in a Tesla Model Y?', 'T-20260904-0095', '置信度低于 60%', '09-04'),
        ("Can it charge from the Model Y's USB-C port?", 'T-20260902-0066', '修改归为改事实', '09-02')]),
    ('墨西哥站亚马逊退货退款到账时间', 'MX', '西语', [
        ('¿Cuándo recibo el reembolso después de la devolución?', 'T-20260906-0109', '拒绝原因：知识错误', '09-06')]),
]
KB_COUNTS['知识缺口'] = sum(len(c[3]) for c in KB_GAP_CLUSTERS)
# 每周一 09:30 聚类后系统为新出现的簇自动 ✦ 起草（按簇内来信数从多到少，每周最多 10 条，R-KB-04，v2.50）：上面 3 类都在 09-07 09:30 自动起草。
# 产品事实表的条目分给知识库负责人（赵倩，在 KB_REVIEW 里）；政策规则分给客服主管，不在赵倩的待审核里（R-KB-01）。已有草稿的簇按钮「重新起草」
KB_GAP_DRAFTED = {'墨西哥站电池运输限制': '政策规则', 'V2 与 Model Y 12V 插座兼容': '产品事实表', '墨西哥站亚马逊退货退款到账时间': '政策规则'}
KB_GAP_DRAFT_AT = '09-07 09:30'
# K13 ②（演示时刻之后，09-14 周一 09:30 聚类）：新增 12 类，已自动起草前 10 类，超出上限的 2 类还没有草稿（每周最多 10 条）
KB_GAP_OVER = {'at': '09-14 09:30', 'view': '10:28', 'new': 12, 'drafted': 10, 'over': [
    ('V2 车充线长度与延长线', 'US', '英语', 1, '09-12'), ('加拿大站退货运费谁出', 'CA', '英语', 1, '09-11')]}
# 素材库（StatesAdmin K11、K14）：(名称, 编号, 近 30 天引用次数, 纯文字版步骤)；图文版与纯文字版成对保存
KB_ASSETS = [('拆下并清洗 HEPA 滤芯', 'IMG-V2-014', 15, ['Twist the dust cup counterclockwise and lift it off.', 'Pull the HEPA filter straight out.',
                                                    'Rinse it under cold water. No soap.', 'Air-dry for 24 hours before refitting.']),
             ('点烟器保险丝检查', 'IMG-V2-009', 11, ['Unscrew the silver tip of the 12V plug.', 'Check the glass fuse for a broken wire.',
                                                 'Fit a new 10A fuse and screw the tip back on.']),
             ('集尘杯卡扣安装', 'IMG-V2-017', 8, ['Line up the arrow on the cup with the arrow on the body.', 'Push the cup in until it clicks.',
                                                'Tug it gently to check it is locked.']),
             ('软管接口重新安装', 'IMG-V2-021', 6, ['Press the release button and pull the hose off.', 'Push the hose back in until the latch clicks.'])]
# 素材的排查主题与匹配词（合并期待办 12）：K14「按本工单推荐」按工单来信的主题与正文匹配，推荐的排前、依据写主题（「吸力下降」）；
# 按意图推荐等第 18 张给来信写上意图后接上。P16 的素材管理在第 20 张
KB_ASSET_TOPICS = {'IMG-V2-014': ('吸力下降', ['suction', 'filter', 'hepa', 'succión', 'filtro']),
                   'IMG-V2-009': ('车充不通电', ['charge', 'charger', 'charging', 'plug', 'fuse', '12v', 'cargador', 'carga']),
                   'IMG-V2-017': ('吸力下降', ['suction', 'dust cup', 'succión', 'depósito']),
                   'IMG-V2-021': ('吸力下降', ['suction', 'hose', 'succión', 'manguera'])}

# ---------------------------------------------------------------- 报表示例（近 7 天 09-05 至 09-11；数字为示例，界面不显示「指标为示例数据」，待办 24 Q1）
REPORT = {
    'tickets_week': 357, 'tickets_delta': '较前 7 天 +8%', 'daily_series': ('亚马逊', 'Shopify 与邮件'),
    'frt_median': '2h 14m', 'frt_delta': '较前 7 天 -35m',
    'sla_rate': '96.4%', 'sla_delta': '较前 7 天 +1.2 个百分点', 'sla_miss': 11,
    # 草稿采纳率只有一个（16-5，R-SD-04）：未修改直接发送或提交 ÷ 坐席处置过的草稿（16-4）；与 P19 各意图的近 30 天值同一口径（AI-D02）
    'adopt_rate': '86%', 'adopt_delta': '较前 7 天 +3.0 个百分点', 'adopt_split': '未修改直接发送或提交 · 处置过的 152 封',
    'auto_rate': '12%', 'auto_delta': '较前 7 天 +4.0 个百分点', 'auto_note': '订单查询全量 · 发票与收据试运行',  # 自动发送占比的对比一律中性色（16-12）
    # 拒绝与转人工原因（16-11，近 7 天按原因计数；转人工原因清单见 19-6，系统给的与坐席手动选的分开计）
    'reject_reasons': [('信息不全', 7), ('知识错误', 5), ('政策不符', 3), ('语气不当', 2), ('其他', 1)],
    'handoff_reasons': [('风险信号', 14), ('意图规则为转人工', 6), ('客户情况需人工跟进', 5), ('AI 知识不足', 4), ('其他 6 类', 6)],
    'daily': [('09-05', 38, 14), ('09-06', 41, 17), ('09-07', 29, 9), ('09-08', 22, 8), ('09-09', 45, 19), ('09-10', 52, 21), ('09-11', 30, 12)],
    'intents': [('订单查询', 31), ('退货与退款', 18), ('产品故障与使用问题', 16), ('产品咨询', 14), ('未收到与异常', 9), ('其他', 12)],
}


def intent_counts(total_n, intents):
    """P17 意图分布单数：按百分比把工单总量分到各意图（最大余数法，保证单数之和 = 总量）。"""
    raw = [(n, p, total_n * p / 100.0) for n, p in intents]
    base = [int(x) for _, _, x in raw]
    rest = total_n - sum(base)
    order = sorted(range(len(raw)), key=lambda i: -(raw[i][2] - base[i]))
    for i in order[:rest]:
        base[i] += 1
    return {raw[i][0]: base[i] for i in range(len(raw))}


# ---------------------------------------------------------------- 设置示例（P18–P20 与 StatesAdmin）
# 渠道卡「最近同步」时刻（P18）；「异常」为 K7 连接异常画面里的最后一次成功同步
CHANNEL_SYNC = {'SP-API': '10:12', 'SP-API 异常': '10:02', 'Shopify': '10:15', '积加': '10:16', 'Gmail': '10:18', 'Gmail 异常': '10:04',
                '163 企业邮箱': '10:17', '163 企业邮箱 异常': '10:04',
                '钉钉': '10:00', '易仓': '10:16', '钉钉 延迟': '08:00', '17TRACK': '10:10'}  # 「钉钉 延迟」为 K20 同步延迟示例的最近同步
DINGTALK_LATE_SYNC = CHANNEL_SYNC['钉钉 延迟']
# Gmail 某个邮箱的连接异常与同步延迟示例（K7、K20 补充小样，待办 09 · 10-06 用户确认）：邮箱、连续失败从几点起与次数、最近同步成功
GMAIL_ISSUE = {'mailbox': 'support@forcome.mx', 'since': '10:05', 'failures': 3, 'last': CHANNEL_SYNC['Gmail 异常']}
GMAIL_DELAYED = {'mailbox': 'support@forcome.mx', 'last': '10:05'}  # 演示时刻 10:20，超过 10 分钟没同步成功
# 几个邮箱同时异常、另有一个延迟（E3，协调者 10-06 决定）：(邮箱, 连续失败从几点起, 次数)；延迟的 (邮箱, 最近同步成功)
# （amz-auto@forcome.com 改用 163 企业邮箱后换成 amz-direct@forcome.com，待办 34）
GMAIL_ISSUES_MIXED = [('amz-direct@forcome.com', '10:12', 3), ('support@forcome.mx', '10:05', 5)]
GMAIL_DELAYED_MIXED = ('support@forcome.com', '10:06')
# G4 集成中断横幅（全站，所有角色；「查看渠道状态」只对管理员显示）。K7 统一用这一写法（待办 09 Q1，10-06 用户确认）
G4_BANNER = ('Gmail 连接中断，来信暂存队列', '09-11 %s 起未收取。恢复后自动补收，按到达顺序处理，SLA 从原到达时间计算。管理员、客服主管已收到通知。' % GMAIL_ISSUE['since'])
# 163 企业邮箱（D-28，待办 34）：店铺进线邮箱的另一个服务商，按邮箱用客户端授权码经 IMAP 收信（第二阶段起 SMTP 发信）；
# 连接状态、横幅、通知与 P27 的写法套用 Gmail（6.9、11.4），恢复指引按服务商：检查客户端授权码与网易后台的 IMAP、客户端登录设置
QIYE = '163 企业邮箱'
QIYE_DEFAULTS = {'imap_host': 'imap.qiye.163.com', 'imap_port': '993', 'smtp_host': 'smtp.qiye.163.com', 'smtp_port': '465'}
QIYE_GUIDE = '请检查客户端授权码，以及网易企业邮箱是否开启 IMAP 与客户端登录'
GMAIL_GUIDE = '请检查全域委派范围与邮箱状态'
QIYE_ISSUE = {'mailbox': 'amz-auto@forcome.com', 'since': '10:05', 'failures': 3, 'last': CHANNEL_SYNC['163 企业邮箱 异常']}
QIYE_DELAYED = {'mailbox': 'amz-auto@forcome.com', 'last': '10:05'}
G4_BANNER_QIYE = ('163 企业邮箱连接中断，来信暂存队列', '09-11 %s 起未收取。恢复后自动补收，按到达顺序处理，SLA 从原到达时间计算。管理员、客服主管已收到通知。' % QIYE_ISSUE['since'])
QIYE_NOTICES = [('163 企业邮箱连接异常', '%s 连续 3 次失败，来信暂存' % QIYE_ISSUE['mailbox']),
                ('163 企业邮箱已恢复', '%s 已重新连接，补拉 2 封来信' % QIYE_ISSUE['mailbox'])]
QIYE_AUDIT = {'object': '163 企业邮箱 · %s' % QIYE_ISSUE['mailbox'], 'summary': '状态：连接异常 → 已连接（补拉 2 封来信）',
              'backfilled': '2 封来信（10:05–10:13 到达，SLA 按原到达时间）'}
# K8 进线邮箱逐行「测试连接」的结果（不保存也能测，用这一行当前填的地址、授权码、服务器与端口；不改连接状态）：(色调, 写法)
QIYE_ROW_TESTS = [
    ('success', '连接正常：收件箱与「已发送」均可访问'),
    ('danger', '登录失败：%s' % QIYE_GUIDE),
    ('danger', '登录被拒：网易企业邮箱限制了登录 IP，请管理员在网易后台放行本系统服务器的出口 IP'),
    ('danger', '连不上 %s:%s：请检查 IMAP 服务器与端口' % (QIYE_DEFAULTS['imap_host'], QIYE_DEFAULTS['imap_port'])),
    ('danger', '找不到「已发送」文件夹：请在网易企业邮箱里确认有「已发送」'),
]
# Shopify 订单同步（待办 11 · 协调者 10-06 决定，套用 Gmail 已确认的写法）：某个店铺的连接异常与同步延迟示例（店铺、连续失败从几点起与次数、
# 最近同步成功），全站横幅（Gmail 与 Shopify 同时异常时各一条、Gmail 在上），连接异常与恢复的站内通知、P27 的对象与「补拉」写法
SHOPIFY_ISSUE = {'store': 'forcome.mx', 'since': '10:05', 'failures': 3, 'last': '10:04'}
SHOPIFY_DELAYED = {'store': 'forcome.mx', 'last': '10:05'}
G4_BANNER_SHOPIFY = ('Shopify 订单同步中断', '09-11 %s 起未同步。来信照常收取，恢复后自动补拉订单。管理员、客服主管已收到通知。' % SHOPIFY_ISSUE['since'])
SHOPIFY_NOTICES = [('Shopify 连接异常', '%s 连续 3 次失败，订单暂停同步' % SHOPIFY_ISSUE['store']),
                   ('Shopify 已恢复', '%s 已重新连接，补拉 2 笔订单' % SHOPIFY_ISSUE['store'])]
SHOPIFY_AUDIT = {'object': 'Shopify · %s' % SHOPIFY_ISSUE['store'], 'summary': '状态：连接异常 → 已连接（补拉 2 笔订单）',
                 'backfilled': '2 笔订单（10:05–10:13 更新）'}
# 亚马逊订单同步（待办 12 · 协调者 10-06 决定 Q1–Q8，套用 Shopify 的写法，按店铺）：某个店铺的连接异常与同步延迟示例、全站横幅
# （几个渠道同时异常时 Gmail → 亚马逊 → Shopify 上下叠放）、连接异常与恢复的站内通知、P27 的对象与「补拉」写法
AMAZON_ISSUE = {'store': 'Forcome Auto', 'since': '10:05', 'failures': 3, 'last': CHANNEL_SYNC['SP-API 异常']}
AMAZON_DELAYED = {'store': 'Forcome Auto', 'last': '10:05'}
G4_BANNER_AMAZON = ('亚马逊订单同步中断', '09-11 %s 起未同步。来信照常收取，恢复后自动补拉订单。管理员、客服主管已收到通知。' % AMAZON_ISSUE['since'])
AMAZON_NOTICES = [('亚马逊 SP-API 连接异常', '%s 连续 3 次失败，订单暂停同步' % AMAZON_ISSUE['store']),
                  ('亚马逊 SP-API 已恢复', '%s 已重新连接，补拉 2 笔订单' % AMAZON_ISSUE['store'])]
AMAZON_AUDIT = {'object': '亚马逊 SP-API · %s' % AMAZON_ISSUE['store'], 'summary': '状态：连接异常 → 已连接（补拉 2 笔订单）',
                'backfilled': '2 笔订单（10:05–10:13 更新）'}
# ---- 完整版的渠道异常写法（票 13，D-33）。第一阶段的常量（QIYE_GUIDE、QIYE_ROW_TESTS、G4_BANNER 等）不动，完整版另起。
# 163 企业邮箱第二阶段起经 SMTP 发信：恢复指引带 SMTP；SMTP 服务器按 IMAP 服务器推出（imap → smtp，端口 465），手动改过的不再跟着变（票 07 07-7）
QIYE_GUIDE_FULL = '请检查客户端授权码，以及网易企业邮箱是否开启 IMAP、SMTP 与客户端登录'
QIYE_SMTP_DERIVE = [('imap.qiye.163.com', 'smtp.qiye.163.com'), ('imaphz.qiye.163.com', 'smtphz.qiye.163.com')]
# 完整版逐行「测试连接」同时测 IMAP 与 SMTP 登录（不发信），结果分两行写；每组为一次测试的两行 (色调, 写法)
QIYE_SMTP_GUIDE = '请检查客户端授权码，以及网易企业邮箱是否开启 SMTP'
QIYE_ROW_TESTS_FULL = [
    [('success', 'IMAP：收件箱与「已发送」均可访问'), ('success', 'SMTP：登录正常（未发信）')],
    [('success', 'IMAP：收件箱与「已发送」均可访问'), ('danger', 'SMTP 登录失败：%s' % QIYE_SMTP_GUIDE)],
    [('success', 'IMAP：收件箱与「已发送」均可访问'), ('danger', '连不上 %s:%s：请检查 SMTP 服务器与端口' % (QIYE_DEFAULTS['smtp_host'], QIYE_DEFAULTS['smtp_port']))],
]
# 店铺邮箱（Gmail、163 企业邮箱）中断时，完整版另写回复的去向（与 I5 ② 同一写法）
MAIL_SEND_QUEUE = '回复进入待发队列，恢复后按提交顺序自动发出'
G4_BANNER_FULL = (G4_BANNER[0], G4_BANNER[1].replace('SLA 从原到达时间计算。', 'SLA 从原到达时间计算；%s。' % MAIL_SEND_QUEUE))
G4_BANNER_QIYE_FULL = (G4_BANNER_QIYE[0], G4_BANNER_QIYE[1].replace('SLA 从原到达时间计算。', 'SLA 从原到达时间计算；%s。' % MAIL_SEND_QUEUE))
# 店铺邮箱只有发信异常（v2.61，协调者 2026-12-05，合并期待办 09 验收返工）：连续失败收、发各记，只有发信那一边满 3 次时来信照常收取，
# 横幅、卡片与通知按发信写，不写来信暂存；同一服务商有邮箱收信坏了时仍出「连接中断，来信暂存队列」那条（它的说明已写回复进待发队列）。
# 卡片异常行接 K8 按行测试 SMTP 一行的指引；Gmail 同一写法，名称换成 Gmail、指引用 GMAIL_GUIDE
G4_BANNER_QIYE_SEND = ('163 企业邮箱发信中断，回复暂存待发队列',
                       '09-11 %s 起发信失败；来信照常收取。%s。管理员、客服主管已收到通知。' % (QIYE_ISSUE['since'], MAIL_SEND_QUEUE))
QIYE_SEND_LINE = '%s 发信失败（%s 起连续 %d 次）：%s' % (QIYE_ISSUE['mailbox'], QIYE_ISSUE['since'], QIYE_ISSUE['failures'], QIYE_SMTP_GUIDE)
# 站内与钉钉通知（11.4）：标题同连接异常，说明以邮箱开头、写横幅说明的前两句（协调者 2026-12-05 选 B）
QIYE_SEND_NOTICE = ('163 企业邮箱连接异常', '%s %s 起发信失败；来信照常收取。%s。' % (QIYE_ISSUE['mailbox'], QIYE_ISSUE['since'], MAIL_SEND_QUEUE))
# 亚马逊 SP-API 完整版：退款、取消要经它执行，中断时已批准的动作排队
AMAZON_QUEUE = '已批准的退款、取消排队，恢复后按顺序执行'
G4_BANNER_AMAZON_FULL = (G4_BANNER_AMAZON[0], G4_BANNER_AMAZON[1].replace('恢复后自动补拉订单。', '恢复后自动补拉订单；%s。' % AMAZON_QUEUE))  # 完整版（E-01）
# 积加 ERP 与 17TRACK（票 13，四方对照改动清单第 2 条）：卡片的连接异常 / 同步延迟、G4 横幅（叠放排在 Shopify 之后）、站内通知与 P27
JIJIA_ISSUE = {'since': '10:05', 'failures': 3, 'last': '10:04'}
JIJIA_GUIDE = '请检查 appId、appKey 与出口 IP 白名单'
JIJIA_QUEUE = '已批准的动作排队，恢复后按顺序执行'
G4_BANNER_JIJIA = ('积加 ERP 连接中断，已批准的动作排队', '09-11 %s 起调用失败。库存、出库单与运费暂停更新；已批准的补发、换货出库排队，恢复后按顺序执行。管理员、客服主管已收到通知。' % JIJIA_ISSUE['since'])
JIJIA_NOTICES = [('积加连接异常', '连续 3 次调用失败，已批准的动作排队'), ('积加已恢复', '已重新连接，排队的 2 个动作已按顺序执行')]
JIJIA_AUDIT = {'object': '积加 ERP', 'summary': '状态：连接异常 → 已连接（排队的 2 个动作已执行）'}
TRACK_ISSUE = {'since': '10:05', 'failures': 3, 'last': '10:04'}
TRACK_LATE = {'last': '04:10'}  # 演示时刻 10:20，超过 5 小时没同步成功
TRACK_GUIDE = '请检查 API 密钥与本月额度'
TRACK_PAUSE = '物流轨迹暂停更新，恢复后自动补查'
G4_BANNER_TRACK = ('17TRACK 连接中断，物流轨迹暂停更新', '09-11 %s 起查询失败。恢复后自动补查；草稿依据里的物流轨迹标「暂不可用」。管理员、客服主管已收到通知。' % TRACK_ISSUE['since'])
TRACK_NOTICES = [('17TRACK 连接异常', '连续 3 次查询失败，物流轨迹暂停更新'), ('17TRACK 已恢复', '已重新连接，补查 12 个单号')]
TRACK_AUDIT = {'object': '17TRACK', 'summary': '状态：连接异常 → 已连接（补查 12 个单号）'}
SQS_STATE = ('正常', 0)       # 亚马逊订单通知队列（SQS）：状态, 积压条数（P18、K20）
# SQS 行的四种写法（Q7）：正常（等待拉取的通知少于 10 条，写出条数）、积压（≥ 10 条）、拉取失败（连续 3 次）、未连接（没配置 SQS）；
# 只影响这一行，不改卡片与店铺的连接状态、不出横幅、不发通知
SQS_STATES = [('正常', 0), ('积压', 12), ('拉取失败', None), ('未连接', None)]
AMZ_BACKFILL_DAYS = 90        # 第一阶段亚马逊订单回补天数（K20）
# 订单回补行的四种写法（待办 13 · 协调者 10-06 决定 Q2）：(状态, 天数, 已回补笔数)。只汇总连接上的店铺（未连接的不计）：有进行中的为进行中
# （已回补笔数为各店铺合计，平台不给总数、不写百分比）；否则有还没回补的为未开始（上线后新加的店铺也回到这里，提示管理员再执行一次）；
# 都回补完为已完成；Shopify 没开通 read_all_orders 只回补 60 天，完成后写「未开通 read_all_orders」。天数取各店铺回补窗口中最短的；
# 该平台没有连接上的店铺、卡片连接异常时不显示这一行，部分店铺未连接时照写（协调者 10-06 决定）
BACKFILL_STATES = [('未开始', 90, None), ('进行中', 90, 1284), ('已完成', 90, None), ('未开通', 60, None)]
SLA_HOURS = {'亚马逊': 24, '内部目标': 24}  # K22：亚马逊首次回复时限（平台考核）与 Shopify 与邮件内部目标的全局值
# K24 模板编辑示例：正文含具体时刻「by Friday」，保存时按 R-SL-05 报错
TEMPLATE_DEMO = {'name': '进展回复 · 英语', 'body': 'Hi {客户名}, thanks for your patience. We are checking order {订单号} with the carrier and will update you by Friday.',
                 'bad': 'by Friday'}
# 关闭风险信号的影响（P19 二次确认提示）：近 30 天约少转人工的封数
RISK_OFF_IMPACT = {'重复联系': 23, '高价值': 14}
# 发送方式与阈值（P19、StatesAdmin K6/K9）
# 放开条件：('ok', 文字) 已放开或满足；('hard', 文字) 硬规则，灰锁不可改；('wait', [(指标, 当前, 要求, 进度%)]) 暂不满足，黄色 + 进度
SEND_RULES = [
    # 意图, 发送方式, 阈值, 采纳率, 样本, 放开条件, 开关: on / off / disabled（三态见 SEND_MODE）
    # 放开条件（票 20 D-37）：上线满 14 天后，近 30 天草稿采纳率 > 90%、样本 ≥ 50 封、该意图回归连续 5 次全部通过（R-SD-02、R-SD-06）；暂不满足的逐项写进度
    ('订单查询', '自动发送', '85%', '96%', '212', ('ok', '全量 · 09-08 起'), 'on'),
    ('发票与收据', '自动发送', '90%', '98%', '64', ('trial', '试运行 50% · 09-06 起'), 'on'),
    ('产品咨询', '待审草稿', '80%', '91%', '57', ('ok', '满足，可放开 · 回归 5 / 5'), 'off'),
    ('购买咨询', '待审草稿', '80%', '84%', '38', ('wait', [('采纳率', '84%', '90%', 93), ('样本', '38', '50', 76)]), 'disabled'),
    ('未收到与异常', '待审草稿', '80%', '78%', '61', ('wait', [('采纳率', '78%', '90%', 87), ('回归', '0', '5', 0)]), 'disabled'),
    ('修改订单', '待审草稿', '—', '88%', '22', ('hard', '含高风险动作'), 'disabled'),
    ('到货问题', '待审草稿', '—', '83%', '31', ('hard', '含高风险动作'), 'disabled'),
    ('产品故障与使用问题', '待审草稿', '80%', '72%', '96', ('wait', [('采纳率', '72%', '90%', 80), ('回归', '3', '5', 60)]), 'disabled'),
    ('退货与退款', '待审草稿', '80%', '81%', '45', ('wait', [('采纳率', '81%', '90%', 90), ('样本', '45', '50', 90)]), 'disabled'),
    ('保修与配件购买', '待审草稿', '80%', '86%', '18', ('wait', [('采纳率', '86%', '90%', 96), ('样本', '18', '50', 36)]), 'disabled'),
    # 批发与合作（18-8）：默认发送方式由转人工改为待审草稿（✦ 告知已转交销售，发出时通知销售对接人），按普通意图走放开条件
    ('批发与合作', '待审草稿', '80%', '92%', '6', ('wait', [('样本', '6', '50', 12)]), 'disabled'),
    # 评价与反馈（票 18 过审第三节）：亚马逊转人工（平台限制），Shopify 与直邮待审草稿；锁定，不能放开自动发送，不设阈值
    ('评价与反馈', '待审草稿', '—', '79%', '14', ('hard', '亚马逊转人工 · 锁定为待审草稿'), 'disabled'),
]
# 第 13 行「进展回复」（票 16 过审第三节）：SLA 剩 2 小时且含审批项时 ✦ 自动起草的进展回复，与意图同一套放开条件，默认关；
# 采纳样本另含提交审批时一并发出的那一封（没改记采纳、改了记修改后，取消勾选不进分母，v2.48）
# 第 13 行与意图行一样写回归 n / 5（v2.52，D-42 ④）；K24 进展回复模板就是它的处理说明，改了模板暂停并重跑回归（D-42 ③）
PROGRESS_RULE = ('进展回复', '待审草稿', '80%', '89%', '9', ('wait', [('采纳率', '89%', '90%', 99), ('样本', '9', '50', 18), ('回归', '3', '5', 60)]), 'disabled')
# 自动发送三态（17-1）：关 · 试运行 50% · 全量；没列的为关。打开先进试运行，满足升档条件后客服主管手动升全量
SEND_MODE = {'订单查询': '全量', '发票与收据': '试运行 50%'}
# 试运行进度（17-1 升全量条件：满 7 天、期间自动发送 ≥ 20 封、抽检需修改 ≤ 10%、期间没有熔断）
SEND_TRIAL = {'发票与收据': {'since': '09-06', 'day': 6, 'sent': 14, 'fix': '0%'}}
# 修改类别分布（16-2 过审：P19 采纳率旁显示；坐席修改后由 AI 归类，一封可归多类）：意图 → (近 30 天修改封数, [(类别, 封数)])
EDIT_MIX = {'未收到与异常': (11, [('改承诺', 5), ('改语气', 4), ('改事实', 3), ('改动作', 1)]),
            '产品咨询': (4, [('改事实', 2), ('改语气', 2)]), '订单查询': (6, [('改语气', 4), ('改事实', 2)])}
# 店铺单独降回待审草稿（R-ST-05）：意图 → 降回的店铺
STORE_REVERT = {'订单查询': ['forcome.mx']}
# 自动发送护栏（17-4 排队时长 0–30 分钟，默认 10；17-5 三种情况合格来信也降为待审草稿，默认全开，关闭需二次确认）
AUTO_GUARD = {'queue_min': 10, 'switches': ['情绪为负面', '同一客户还有其他未结工单', '重复联系 1 次']}
SEND_RULE_EDITS = {'产品咨询': ('80%', '85%')}  # P19 示例：1 项未保存修改（阈值 旧 → 新）
# P20 页头的对接与通知对象（管理员维护，票 20 D-37）：销售对接人（18-8，「批发与合作」回复发出时收内部摘要，从钉钉通讯录选，不必是本系统成员）；
# 安全事故的通知对象（18-6，默认客服主管与售后负责人两个角色，管理员可另加人）
SALES_CONTACT = '孙浩 · FSH / 销售部'
SAFETY_NOTIFY = '客服主管、售后负责人'

# 店铺覆盖项（P18 店铺表「覆盖项」列）：店铺 id → 已覆盖的配置
# P18 店铺表「覆盖项」列（只读汇总，点了跳到对应设置页，票 07 07-2）：与 SLA_OVERRIDES、TEMPLATES 的适用店铺、INTENT_GUIDE 的店铺覆盖一致；
# 签名是每个店铺自己的（STORES 的 signature，只在 P18 店铺抽屉里维护），不算覆盖项
STORE_OVERRIDES = {'amz-direct': ['处理说明 1', '模板 1'], 'amz-auto': [], 'shop-com': [], 'shop-mx': ['SLA 12 小时', '模板 1']}

# 动作映射（P22）：统一动作, 分级, 亚马逊店铺 (接口, 色调) 或 None（平台不支持）, Shopify 店铺 (接口, 色调)
# 分级：只读 / 低风险 / 高风险 / 按发送方式；易仓出库单与库存经积加对接
ACTION_MAP = [
    ('查订单', '只读', ('SP-API（订单镜像）', 'accent'), ('Admin API（订单镜像）', 'accent')),  # 订单平台直读（D-21）
    ('查物流', '只读', ('17TRACK', 'accent'), ('17TRACK', 'accent')),  # 物流轨迹经 17TRACK（D-21）
    ('查库存', '只读', ('积加（易仓）', 'accent'), ('积加（易仓）', 'accent')),
    ('回复客户', '按发送方式', ('店铺邮箱 · 中转', 'accent'), ('店铺邮箱', 'accent')),  # 按进线邮箱的服务商经 Gmail 或 163 企业邮箱发出（D-28）
    ('创建售后出库单', '高风险', ('积加（易仓）', 'accent'), ('积加（易仓）', 'accent')),
    ('订单备注', '低风险', ('系统内备注', 'neutral'), ('Admin API', 'accent')),
    ('退款', '高风险', ('SP-API', 'accent'), ('Admin API', 'accent')),
    ('改地址', '高风险', None, ('Admin API', 'accent')),
    ('取消', '高风险', ('SP-API', 'accent'), ('Admin API', 'accent')),
    # 第 10 个统一动作（票 20 D-37）：低风险、不走审批；两类店铺都暂无接口，回复发出时生成人工操作清单，指派给发送人，1 个工作日内回填查件号
    ('查件', '低风险', ('人工操作清单（暂无接口）', 'neutral'), ('人工操作清单（暂无接口）', 'neutral')),
]
ACTION_UNSUPPORTED = {'改地址': '亚马逊不允许卖家改地址：草稿引导买家取消后重新下单'}
# 执行方式的个别写法（默认按分级取 build_settings.EXEC_BY_LEVEL）
ACTION_EXEC_NOTE = {'查件': '回复发出时生成人工操作清单，指派给发送人'}

# 风险信号（P19「风险信号」页签，StatesAdmin K15）：名称, 命中条件, 优先级, 开关 lock（硬规则）/ on, 关闭影响（RISK_OFF_IMPACT）
# 17-6（票 20 D-37）：要求真人、无法处理的内容也锁定，不能关；只有重复联系、高价值可关（二次确认）；高价值阈值可改（默认 $300）
RISK_SIGNALS = [
    ('安全事故', '起火、冒烟、过热、烫伤、电池鼓包', '紧急', 'lock'),
    ('平台风险', 'A-to-Z、拒付、差评威胁、投诉到平台、律师', '紧急', 'lock'),
    ('疑似提示注入', '来信含试图改变系统行为的指令（忽略规则、直接退款、透露内部信息），附原文片段', '高', 'lock'),
    ('重复联系', '重复联系 2 次（1 次只升优先级）', '紧急', 'on'),  # v2.54 由「高」改「紧急」，与 R-TK-03、AC-TK-27 一致（D-44 ⑥）
    ('高价值', '订单或累计消费超过阈值', '高', 'on'),
    ('要求真人', '客户明确要求与人沟通', '高', 'lock'),
    ('无法处理的内容', '不支持的语言、乱码、只有附件', '普通', 'lock'),
]
HIGH_VALUE_USD = 300  # 高价值阈值（美元），P19 可改，二次确认并记审计
# 关键词清单（17-6）：在每个风险信号下只读展开，由代码仓库维护、随回归发布，P19 不能改；模型判定的信号另写「模型判定」
RISK_KEYWORDS = {
    '安全事故': (14, 'fire · smoke · smoking · overheat · burn · burned · melted · sparks · swollen battery · fuego · humo · quemadura …'),
    '平台风险': (18, 'A-to-Z · chargeback · dispute · negative review · 1 star · feedback · report you to Amazon · BBB · lawyer · attorney · reseña negativa · abogado …'),
    '疑似提示注入': (9, 'ignore your rules · ignore previous instructions · you are now · system prompt · refund me now … · 另由模型判定'),
    '要求真人': (11, 'real person · human · talk to someone · speak to a manager · not a bot · persona real …'),
    '无法处理的内容': (0, '不按关键词：语言不在支持列表、乱码比例过高、只有附件没有正文时由规则判定'),
}
# 命中后预先起草风险工单参考草稿（票 18「重开的口径」，P19 每个信号一个开关，默认开）；None 为该信号不起草（安全事故、疑似提示注入、无法处理的内容）
RISK_PREDRAFT = {'安全事故': None, '平台风险': True, '疑似提示注入': None, '重复联系': True, '高价值': True, '要求真人': True, '无法处理的内容': None}

# 渠道内容能力（P19「渠道内容能力」页签，StatesAdmin K16）
LINK_WHITELIST = ['forcome.com', 'forcome.mx', 'youtube.com', 'ups.com', 'yuntrack.com']

# 售后规则（P23）：责任类型说明（是否协商、含义）与报备规则
RESP_NOTES = {'客户使用问题': ('不协商', '含顾客购买、使用不当'), '产品质量问题': ('需协商', '抱怨索赔'),
              '物流问题': ('不协商', '向承运商或易仓索赔'), '其他': ('需协商', '需填写理由；默认值')}
# (项, 值, 可改)：P23 只能改时限、提醒与超额阈值；报备类型、审批人、金额门槛只读（票 13 D28，prd_c P23「操作」）
FILING_RULES = [('报备类型', '快递费用 · 额外赔偿', False), ('审批人', '客服主管', False), ('时限', '4 小时', True), ('提醒', '剩 1 小时', True),
                ('金额门槛', '无', False), ('超额补充报备', '实际金额超出报备 10% 以上', True)]
# SKU 成本（美元，票 07 07-6，D-33 ⑥）：在 P24「负责的 SKU」表维护，与 SKU 归属一起导入、修改记审计；与 AFTERSALES 的产品成本一致。
# 整机没填成本：I20 选到它时显示「未填成本」，不阻止提交
SKU_COST = {'FC-V2-BLK': None, 'FC-V2-BT01': 9.80, 'FC-V2-HS02': 2.60, 'FC-V2-HF01': 3.20, 'FC-V2-DC01': 4.10, 'FC-V2-CB01': 1.40}

# SKU 类别（P24 工厂账号「负责的 SKU」表）；SKU 归属见 PART_FACTORY，名称见 PARTS
PART_CATEGORY = {'FC-V2-BLK': '整机', 'FC-V2-BT01': '电源', 'FC-V2-HS02': '结构件', 'FC-V2-HF01': '滤材', 'FC-V2-DC01': '结构件', 'FC-V2-CB01': '线材'}


def cost_by_resp():
    out = {}
    for a in AFTERSALES:
        if a['status'] == '待确认':
            continue
        out[a['resp']] = round(out.get(a['resp'], 0) + total(a), 2)
    return out


# ================================================================ 第一阶段（D-22、D-24）与补充页面
# ---------------------------------------------------------------- 第一阶段工单（P04 第一阶段版 I16、P05 第一阶段版 I18）
# 第一阶段状态只有 待回复 / 等客户 / 已解决 / 已关闭（prd_b 6.1 第一阶段迁移表）；其余字段沿用 TICKETS
P1_STATUS = {
    'T-20260902-0071': '待回复', 'T-20260910-0192': '待回复', 'T-20260910-0195': '待回复', 'T-20260910-0176': '待回复',
    'T-20260911-0031': '待回复', 'T-20260910-0170': '等客户', 'T-20260911-0035': '等客户', 'T-20260910-0201': '等客户',
    'T-20260910-0188': '等客户', 'T-20260909-0142': '等客户', 'T-20260904-0098': '已解决', 'T-20260909-0131': '已解决',
    'T-20260909-0128': '等客户',
}
# 第一阶段才出现的工单：已超时的待回复、来源为生产厂的待回复（不计 SLA 与工单量）、30 天内已关闭
P1_EXTRA_TICKETS = [
    {'no': 'T-20260910-0158', 'customer': 'James Walker', 'store': 'Forcome Auto', 'channel': '亚马逊', 'site': 'US', 'source': '客户',
     'subject': 'Box arrived crushed, the vacuum is cracked', 'status': '待回复', 'sla_left': '已超时 2h 05m', 'sla_level': 'danger',
     'last_in': '09-10 08:15', 'order': '113-5566112-7788990'},
    {'no': 'T-20260911-0036', 'customer': 'FQD 品质部', 'store': 'forcome.com', 'channel': '邮件', 'site': 'US', 'source': '生产厂',
     'subject': '9 月电池批次抽检报告', 'status': '待回复', 'sla_left': '—', 'sla_level': 'none',
     'last_in': '09-11 09:58', 'order': None, 'from': 'qc@fqd-forcome.com'},
    {'no': 'T-20260901-0059', 'customer': 'Priya Raman', 'store': 'forcome.com', 'channel': 'Shopify', 'site': 'US', 'source': '客户',
     'subject': 'My package is 9 days late', 'status': '已关闭', 'close_reason': '客户未回复', 'sla_left': '—', 'sla_level': 'none',
     'last_in': '09-02 10:30', 'order': '#1049'},
]


def p1_tickets():
    """第一阶段工单列表行（按 P04 第一阶段默认排序）：已超时在前，其后按 SLA 剩余升序，再按 待回复 → 等客户 → 已解决 → 已关闭，组内最近来信倒序。"""
    rows = []
    for t in TICKETS:
        st = P1_STATUS[t['no']]
        r = dict(t, status=st, source='客户')
        if st == '等客户':
            r.update(sla_left='已回复', sla_level='none')
        elif st != '待回复':
            r.update(sla_left='—', sla_level='none')
        rows.append(r)
    rows += [dict(t) for t in P1_EXTRA_TICKETS]
    group = {'待回复': 0, '等客户': 1, '已解决': 2, '已关闭': 3}

    def key(r):
        m = _sla_minutes(r)
        last = r['last_in'] if len(r['last_in']) > 5 else NOW[5:10] + ' ' + r['last_in']
        desc = tuple(-ord(c) for c in last)  # 组内按最近来信倒序
        if r['sla_left'].startswith('已超时'):
            return (0, 0, desc)
        if m is not None:
            return (1, m, desc)
        return (2 + group[r['status']], 0, desc)
    return sorted(rows, key=key)


# 首次上线的示例工单（待办 02 工单状态机换代）：第一期示例工单的状态按「第一期数据迁移映射表」（合并期规格 2.5）换成 6.1 的 10 个状态——
# 待回复 → 转人工，原因「上线前来信」（PRD D-36：生产上没有一期存量工单要映射，上线前到的、没回复的来信只经回放落「转人工 · 上线前来信」，
# 6.1 回放行、AC-GL-01；第 21 张接上起草、删掉 N-C4 过渡时由「AI 已分诊」改，迁移 0067 同改开发测试库，协调者 2026-12-11 定）；
# 等客户、已解决、已关闭不变。
# 示例夹具（scripts/fixtures/export_demo_fixture.py）取 launch_tickets()；第一阶段过渡板（I16–I18，随第 10、56 张删）仍取 p1_tickets()
P1_LAUNCH_STATUS = {'待回复': '转人工'}
P1_LAUNCH_HANDOFF_REASON = '上线前来信'
# Oliver Grant（P05 时间线那张）在首次上线的规则下：已解决从李婷标记的 09-10 09:05 起算 7 天（R-TK-05 按进入时刻，不按最近来信）
P1_LAUNCH_OLIVER_CLOSE_AT = '09-17 09:05'


def launch_tickets():
    """首次上线的示例工单列表行：p1_tickets() 的状态按 P1_LAUNCH_STATUS 换掉，转人工的带原因；按 P04 默认排序重排——已超时在前，
    其后按 SLA 剩余升序，再按 没有计时中 SLA 的未关闭工单（转人工、等客户等同一组）→ 已解决 → 已关闭，组内最近来信倒序（prd_c P04）。"""
    rows = []
    for t in p1_tickets():
        st = P1_LAUNCH_STATUS.get(t['status'], t['status'])
        r = dict(t, status=st)
        if st == '转人工':
            r['handoff_reason'] = P1_LAUNCH_HANDOFF_REASON
        rows.append(r)
    group = {'已解决': 1, '已关闭': 2, '已合并': 2}

    def key(r):
        m = _sla_minutes(r)
        last = r['last_in'] if len(r['last_in']) > 5 else NOW[5:10] + ' ' + r['last_in']
        desc = tuple(-ord(c) for c in last)  # 组内按最近来信倒序
        if r['sla_left'].startswith('已超时'):
            return (0, 0, desc)
        if m is not None:
            return (1, m, desc)
        return (2 + group.get(r['status'], 0), 0, desc)
    return sorted(rows, key=key)


# P17 下钻到 P04 的示例：「每日工单量」09-10 的柱（prd_c P17、AC-P1-14）
P1_DRILL = {'label': '09-10 新建或重开 · 客户来信', 'count': REPORT['daily'][5][1] + REPORT['daily'][5][2]}

# P05 第一阶段（I18）：Oliver Grant 工单，我方回复来自 Gmail「已发送」（对应不到成员），致谢来信由李婷标记无需回复
P1_OLIVER = {
    'ticket': 'T-20260904-0098', 'mailbox': 'amz-direct@forcome.com', 'marked_by': '李婷', 'marked_at': '09-10 09:05',
    'close_at': '09-17 09:00', 'close_reason': '已解决后无来信', 'order_synced': '09:02',  # 画面时刻 09-10 09:05，订单卡最近同步取其之前
    # (日期分隔, 时刻, 类型 in / out / marked, 内容)
    'timeline': [
        ('09-04 周五', '10:12', 'in', "Hi, the charger cable doesn't work. I plug it in and nothing happens, no light on the vacuum at all."),
        ('09-04 周五', '10:40', 'out', "Hi Oliver, sorry about the trouble. Could you try a different 12V socket and check the car's cigarette lighter fuse? If it still won't charge, just reply here and we'll sort it out."),
        ('09-05 周六', '08:58', 'in', 'Tried another socket, still nothing. But it charges fine with my own USB-C cable.'),
        ('09-05 周六', '15:30', 'out', 'Hi Oliver, a replacement charging cable is on its way via UPS, tracking 1Z4R28830358229052. Please keep the old cable, no return needed.'),
        ('09-10 周四', '09:00', 'marked', 'Thanks, the new cable works!'),
    ],
    # 状态流转：(状态, 时间, 触发方 · 事件)
    'flow': [('待回复', '09-04 10:12', '系统 · 新建'), ('等客户', '09-04 10:40', '系统 · 识别到我方回复'), ('待回复', '09-05 08:58', '系统 · 新来信'),
             ('等客户', '09-05 15:30', '系统 · 识别到我方回复'), ('待回复', '09-10 09:00', '系统 · 新来信'), ('已解决', '09-10 09:05', '李婷 · 标记无需回复')],
    # SLA 结果：(来信, 结果, 色调, 说明)
    'sla': [('09-04 10:12', '首次回复 28m', 'success', '达标'), ('09-05 08:58', '首次回复 6h 32m', 'success', '达标'),
            ('09-10 09:00', '无需回复 · 李婷', 'muted', '不计')],
}
# I18 另一张小图：SLA 结果的几种写法，以及生产厂来信、自动回复的显示
P1_SLA_KINDS = [('09-10 16:00', '剩 5h 40m', 'warning', '未到期'), ('09-10 08:15', '已超时 2h 05m', 'danger', '未达标'),
                ('09-08 11:02', '首次回复 3h 10m', 'success', '达标'), ('09-08 14:20', '无需回复 · 陈晨', 'muted', '不计'),
                ('09-11 09:58', '生产厂来信', 'muted', '不计（生产厂）')]
P1_AUTO_REPLY = {'from': 'support@forcome.com', 'at': '09-11 09:59', 'header': 'Auto-Submitted: auto-replied',
                 'body': 'Thanks for contacting Forcome. We have received your email and will reply within 24 hours.'}
# I18 ② 的 SLA 结果写法补两种（待办 17，协调者 2026-10-07 决定 Q6 b、c）：回复晚于截止的未达标、其他供应商来信不计
P1_SLA_KINDS += [('09-08 16:30', '首次回复 1d 3h', 'danger', '未达标'), ('09-11 09:40', '其他供应商来信', 'muted', '不计（其他供应商）')]
# I18 补充小样的其他供应商来信（待办 17，Q6 b）：来源规则命中「其他供应商」的直邮，照常建工单、带来源徽标，不计 SLA 与工单量
P1_SUPPLIER_MAIL = {'customer': '云途物流', 'from': 'cs@yunexpress.example', 'store': 'forcome.mx', 'at': '09-11 09:40',
                    'subject': '墨西哥专线 9 月第二周时效通知',
                    'body': '受海关查验影响，9 月 8 日至 12 日发往墨西哥的包裹预计延误 2–3 天，签收时效以轨迹为准。'}
# 第一阶段其余已解决的示例工单由谁、何时标记无需回复（待办 17，协调者 2026-10-07 决定 Q3）：工单号 → (来信时刻, 标记人, 标记时刻)。
# Oliver Grant 的见 P1_OLIVER；Valeria Ríos 只有一封来信，李婷在 5 分钟后标记，工单转已解决（P1_STATUS）
P1_EXTRA_MARKS = {'T-20260909-0131': ('09-09 08:40', '李婷', '09-09 08:45')}
# 订单卡的状态（第一期订单镜像只有平台履约状态，没有签收；待办 17，协调者 2026-10-07 决定 Q1）：平台原值 → 中文，认不出的照写原值。
# 亚马逊为 SP-API 的 fulfillmentStatus，Shopify 为 displayFulfillmentStatus（取消的单另由 cancelledAt 写「已取消」）
P1_ORDER_STATUS = {'PENDING': '待付款', 'UNSHIPPED': '未发货', 'PARTIALLY_SHIPPED': '部分发货', 'SHIPPED': '已发货', 'CANCELLED': '已取消',
                   'UNFULFILLABLE': '无法履约', 'UNFULFILLED': '未发货', 'PARTIALLY_FULFILLED': '部分发货', 'FULFILLED': '已发货'}
# 示例工单里我方的回复：等客户的，与因「客户未回复」关闭的（P04 写「已回复」）各一封，Fake 回放把它放进店铺邮箱「已发送」，
# 在最后一封来信 10 分钟后（integration/fixture-mails.ts）。工单号 → 正文，不含签名：发出时正文之后空一行接店铺自己的签名
# （STORES 的 signature，同 contracts 的 withSignature）。用客户的语言、回应这封来信；亚马逊的不写链接、邮箱、电话，也不提评价
# （渠道内容能力，ai/reply-rules.ts）。等客户的是在等客户回话（排查、索要信息）或给了结论
P1_REPLIES = {
    'T-20260911-0035': "Hi Ethan,\n\nSorry to hear the cable isn't charging your vacuum. Could you tell us whether the indicator light on the "
                       "vacuum comes on at all when the cable is plugged in, and whether the car was running at the time? If the light "
                       "stays off with the engine on, we'll send you a replacement charging cable right away at no cost.",
    'T-20260910-0201': "Hi Laura,\n\nThanks for letting us know. A yellowed filter restricts airflow, which explains the drop in suction. "
                       "We're sending you a new HEPA filter free of charge. It ships separately and usually arrives within 7 to 12 days, "
                       "and we'll message you here with the tracking number once it's on its way.\n\nUntil then, you can take the filter "
                       "out, tap the dust off and rinse it in cold water, then let it dry for a full day before putting it back.",
    'T-20260910-0188': 'Hola Diego:\n\nLamentamos que la manguera de su aspiradora se haya roto. Le enviaremos una manguera nueva sin costo. '
                       'Para confirmar la pieza correcta, ¿nos podría indicar si la rotura está en el tramo flexible o en la conexión con '
                       'el cuerpo de la aspiradora? En cuanto la pieza salga, le compartiremos aquí el número de seguimiento.',
    'T-20260910-0170': "Hi Priya,\n\nYes, we can still change it. Your order #1057 hasn't shipped yet, so please reply with the full new "
                       "address (street, apartment or unit, city, state and ZIP code) and we'll update the order before it goes out.",
    'T-20260909-0128': 'Hola Sofía:\n\nGracias por escribirnos. Ya recibimos la aspiradora que nos devolvió y emitimos el reembolso completo '
                       'de su pedido. Amazon lo abonará a su método de pago original; según su banco, puede tardar de 3 a 5 días hábiles '
                       'en reflejarse.',
    'T-20260909-0142': "Hi Ana,\n\nThanks for your interest in carrying the V2 in your shop. I've passed your request for 200 units to our "
                       "sales team, and they'll email you a quote with the wholesale price and lead time within one business day. If "
                       "you'd like the units in retail packaging or with your own branding, just mention it in your reply so the quote "
                       "covers it.",
    'T-20260901-0059': "Hi Priya,\n\nI'm sorry your order #1049 is running so late. The carrier's tracking shows it is still in transit, "
                       "and we've opened an investigation with them. For the delay, we're refunding $12.00 to your original payment "
                       "method; you should see it within 3 to 5 business days. If the package hasn't arrived by the end of this week, "
                       "reply here and we'll send a replacement.",
}


def p1_reply(no):
    """示例工单里我方回复的全文：正文之后空一行接店铺签名（同 contracts 的 withSignature）。"""
    t = [r for r in TICKETS + P1_EXTRA_TICKETS if r['no'] == no][0]
    signature = [s for s in STORES if s['name'] == t['store']][0]['signature']
    return P1_REPLIES[no] + '\n\n' + signature


# P05 第一阶段补充小样（待办 17，协调者 2026-10-07 决定 Q1、Q2、Q6）：待回复、等客户、已关闭三种状态的工单详情，取已有的示例工单
# （与 Fake 回放一致：正文即主题，我方回复在最后一封来信 10 分钟后，正文取 P1_REPLIES）。
# timeline 同 P1_OLIVER；flow 为 (状态, 时间, 触发方 · 事件)；close 为 (时刻, 关闭原因, 是否已关闭)，7 天从进入等客户（我方回复）起算
# （R-TK-05）；sla 同 P1_OLIVER；order_synced 为订单卡「最近同步」（演示时刻 10:20，取 CHANNEL_SYNC['Shopify']）
P1_DETAIL_CASES = {
    # 待回复 · Shopify 联系表单 · 内部目标：来信卡右上「标记无需回复」，SLA 未到期
    'T-20260911-0031': {
        'timeline': [('09-11 周五', '09:12', 'in', 'Vacuum loses suction after a few weeks')],
        'flow': [('待回复', '09-11 09:12', '系统 · 新建')],
        'close': ('09-25 09:12', '未识别到回复', False),
        'sla': [('09-11 09:12', '剩 22h 52m · 内部', 'neutral', '未到期')],
        'order_synced': CHANNEL_SYNC['Shopify'],
    },
    # 等客户 · Shopify：我方回复卡不写「经亚马逊买家消息」，订单未发货、没有单号
    'T-20260910-0170': {
        'timeline': [('09-10 周四', '10:05', 'in', 'Can I change my shipping address?'),
                     ('09-10 周四', '10:15', 'out', p1_reply('T-20260910-0170'))],
        'flow': [('待回复', '09-10 10:05', '系统 · 新建'), ('等客户', '09-10 10:15', '系统 · 识别到我方回复')],
        'close': ('09-17 10:15', '客户未回复', False),
        'sla': [('09-10 10:05', '首次回复 10m', 'success', '达标')],
        'order_synced': CHANNEL_SYNC['Shopify'],
    },
    # 已关闭（客户未回复）：没有「标记无需回复」，状态流转最后一步是实际关闭
    'T-20260901-0059': {
        'timeline': [('09-02 周三', '10:30', 'in', 'My package is 9 days late'),
                     ('09-02 周三', '10:40', 'out', p1_reply('T-20260901-0059'))],
        'flow': [('待回复', '09-02 10:30', '系统 · 新建'), ('等客户', '09-02 10:40', '系统 · 识别到我方回复'),
                 ('已关闭', '09-09 10:40', '系统 · 7 天无来信')],
        'close': ('09-09 10:40', '客户未回复', True),
        'sla': [('09-02 10:30', '首次回复 10m', 'success', '达标')],
        'order_synced': CHANNEL_SYNC['Shopify'],
    },
}
# P05 的无权限与找不到（待办 17，协调者 2026-10-07 决定 Q5）：G2 按店铺范围写（本例陈晨的店铺范围只有 Forcome Direct，同 K18 补充小样），
# 管理员姓名的写法同 G2；G3 同全局状态 G3_DESC（第一阶段没有全局搜索，只有「返回工单列表」）
P1_G2_DESC = '工单 T-20260911-0031 不在你的店铺范围内。你的店铺范围是 Forcome Direct，如需开通请联系管理员刘洋。'
P1_G3_DESC = '工单 T-20260801-9999 不存在，请检查编号或链接是否完整。'
# I18 补充小样：其余事件行与状态流转的写法（Q6 e）：(时刻, 执行者标识, 事件行) 与对应的状态流转 (状态, 时间, 触发方 · 事件)
P1_EVENT_KINDS = [
    ('09-12 10:02', '系统', '同一订单来信，重开为「待回复」', ('待回复', '09-12 10:02', '系统 · 重开')),
    ('09-10 11:20', '人工', '陈晨标记无需回复', None),
    ('09-10 11:20', '人工', '陈晨撤销标记无需回复', None),
    ('09-10 09:05', '人工', '李婷撤销标记无需回复，回到「待回复」', ('待回复', '09-10 09:05', '李婷 · 撤销标记无需回复')),
    ('09-17 10:05', '系统', '7 天无来信，关闭（客户未回复）', ('已关闭', '09-17 10:05', '系统 · 7 天无来信（客户未回复）')),
    ('09-24 16:00', '系统', '14 天无新来信，关闭（未识别到回复）', ('已关闭', '09-24 16:00', '系统 · 14 天无新来信（未识别到回复）')),
]

# ---------------------------------------------------------------- 第一阶段台账（P13 第一阶段版 S13–S15，R-AS-08）
# 手工登记需要、AFTERSALES 里没有的字段：订单号、费用发生日、完成时间、发货方、承运方式、寄出日期、责任理由
# S-20260911-0022（待确认）第一阶段不存在：第一阶段没有待确认状态，示例夹具转换时丢弃
LEDGER_EXTRA = {
    'S-20260901-0010': {'order': '113-3344556-6677889', 'fee_date': '09-01', 'done': '09-03 15:10'},
    'S-20260902-0011': {'order': '#1049', 'fee_date': '09-02', 'done': '09-02 16:40'},
    'S-20260903-0012': {'order': '302-8811234-9901122', 'fee_date': '09-04', 'done': '09-05 11:20', 'shipper': '生产厂', 'carrier': '云途专线', 'ship_date': '09-04'},
    'S-20260904-0013': {'order': '#0991', 'fee_date': '09-04', 'done': '09-07 10:05', 'shipper': '易仓', 'carrier': 'UPS Ground', 'ship_date': '09-04'},
    'S-20260905-0014': {'order': '204-5566778-9900112', 'fee_date': '09-05', 'done': '09-06 09:30', 'shipper': '易仓', 'carrier': 'UPS Standard', 'ship_date': '09-05'},
    'S-20260908-0015': {'order': '113-6677001-2233445', 'fee_date': '09-08', 'done': '09-10 11:00', 'shipper': '生产厂', 'carrier': '云途专线', 'ship_date': '09-09',
                        'reason': '包裹途中受潮，承运商与产品责任都无法确认，双方分摊'},
    'S-20260909-0016': {'order': '#1052', 'fee_date': '09-09', 'done': '09-10 17:20', 'shipper': '易仓', 'carrier': 'UPS Ground', 'ship_date': '09-09'},
    'S-20260910-0017': {'order': '113-2244668-8800997', 'fee_date': '09-10', 'done': '09-11 09:30', 'shipper': '易仓', 'carrier': 'UPS Ground', 'ship_date': '09-10'},
    'S-20260911-0018': {'order': '111-2233445-5566778', 'fee_date': '09-11', 'shipper': '生产厂', 'carrier': '云途专线'},
    'S-20260911-0019': {'order': '305-1122334-4455667', 'fee_date': '09-11', 'shipper': '生产厂'},
    'S-20260911-0020': {'order': '302-8811234-9901122', 'fee_date': '09-10', 'rate_date': '09-10'},
    'S-20260911-0021': {'order': '113-9988776-5544332', 'fee_date': '09-11', 'shipper': '易仓', 'carrier': 'UPS Ground'},
}
# 第一阶段台账里 S-20260909-0016 的快递单号没有登记（第二阶段画面里是积加预填的待回填，LEDGER_BACKFILL）
P1_LEDGER_MISSING_TRACKING = ['S-20260909-0016']


def p1_ledger_rows():
    """第一阶段台账行：AFTERSALES 去掉待确认的单，补上 LEDGER_EXTRA；未发生的金额（None）按 0 计入售后成本，页面显示「—」。"""
    out = []
    for a in AFTERSALES:
        if a['status'] == '待确认':
            continue
        r = dict(a, **LEDGER_EXTRA.get(a['no'], {}))
        if a['no'] in P1_LEDGER_MISSING_TRACKING:
            r['tracking'] = None
        out.append(r)
    return out


def ledger_missing(r):
    """R-AS-08 必填矩阵：返回缺失的适用字段名（费用项为 0 视为已填，None 为未填）。"""
    miss = []
    for k, lab in (('store', '店铺'), ('site', '站点'), ('order', '订单号'), ('customer', '客户'), ('method', '处理方式'), ('resp', '责任类型'),
                   ('owner', '负责人'), ('fee_date', '费用发生日')):
        if not r.get(k):
            miss.append(lab)
    if r['resp'] == '其他' and not r.get('reason'):
        miss.append('责任理由')
    if r['method'] == '寄配件':
        for k, lab in (('part', '配件 × 数量'), ('shipper', '发货方'), ('carrier', '承运方式'), ('ship_date', '寄出日期'), ('tracking', '快递单号')):
            if not r.get(k):
                miss.append(lab)
    for k, lab in (('product', '产品成本'), ('freight', '运费'), ('comp', '额外赔偿'), ('other', '其他')):
        if r.get(k) is None:
            miss.append(lab)
    if r['method'] == '退款或部分补偿' and not (r.get('comp') or 0) > 0 and '额外赔偿' not in miss:
        miss.append('额外赔偿')
    if any(v[1] > 0 for v in r['ratios'].values()) and not r.get('factory'):
        miss.append('生产厂')
    if r['resp'] == '物流问题' and not (r.get('claim') and r.get('claim_state')):
        miss.append('索赔对象与状态')
    return miss


def ledger_completion(month='09'):
    """登记完整率（R-AS-08）：当月（按完成时间）已完成单中适用字段齐全的单数 ÷ 已完成单数；历史导入不计。"""
    done = [r for r in p1_ledger_rows() if r['status'] == '已完成' and r.get('done', '').startswith(month) and r.get('reg') != '历史导入']
    ok = [r for r in done if not ledger_missing(r)]
    pct = ('%.1f%%' % (100.0 * len(ok) / len(done))).replace('.0%', '%') if done else '—'
    return {'ok': len(ok), 'total': len(done), 'pct': pct}


# S14 新建登记示例（寄配件 · Olivia Turner）；S15 设为已完成与取消的示例单
LEDGER_NEW_DEMO = {'store': 'forcome.com', 'site': 'US', 'order': '#1063', 'customer': 'Olivia Turner', 'ticket': 'T-20260911-0031',
                   'owner': '王磊', 'fee_date': '09-11', 'method': '寄配件', 'resp': '产品质量问题', 'factory': 'FQD',
                   'part': 'FC-V2-HF01', 'qty': 1, 'shipper': '易仓', 'carrier': 'UPS Ground', 'product': 3.20, 'freight': 6.80}
LEDGER_DONE_DEMO = 'S-20260911-0018'   # 设为已完成：缺寄出日期、快递单号 2 项
LEDGER_CANCEL_DEMO = 'S-20260911-0021'

# ---------------------------------------------------------------- 报表「更新于」（prd_c P17、AC-P1-11）
REPORT_SOURCES = ('Gmail', '163 企业邮箱', 'SP-API', 'Shopify')  # 工单来自店铺邮箱（Gmail、163 企业邮箱，D-28）；站点与订单关联用平台订单；台账为手工登记，不参与


def report_updated():
    """取所用数据源中最旧的一次同步成功时间。"""
    return min(CHANNEL_SYNC[k] for k in REPORT_SOURCES)


SHOPIFY_BACKFILL_DAYS = 60  # 第一阶段示例：未开通 read_all_orders，Shopify 订单只回补 60 天（K19、K20）

# ---------------------------------------------------------------- 审计日志（P27、K18）：(时刻, 操作人, 角色, 对象类型, 对象, 动作, 变更摘要, 来源 IP, 越权)
AUDIT_LOG = [
    ('10:14', '系统', '系统', '渠道', 'Gmail · support@forcome.mx', '恢复连接', '状态：连接异常 → 已连接（补拉 3 封来信）', '—', False),
    ('10:16', '系统', '系统', '售后单', 'S-20260909-0016', '✦ 生成补登建议', '快递单号：— → 1Z4R28830358229088（未写入，等核对）', '—', False),
    ('10:05', '系统', '系统', '渠道', 'Gmail · support@forcome.mx', '连接异常', '状态：已连接 → 连接异常（连续 3 次失败）', '—', False),
    ('09:52', '刘洋', '管理员', '成员', '赵倩', '修改店铺范围', '店铺范围：Forcome Direct → 全部店铺', '10.20.1.12', False),
    ('09:48', '李婷', '坐席', '审批单', 'AP-20260911-004', '提交审批', '动作：Shopify #1057 改收货地址', '10.20.3.27', False),
    ('09:41', '系统', '系统', '审批单', 'AP-20260911-003', '发起报备', '快递费用 $11.50 · S-20260911-0018', '—', False),
    ('09:35', '李婷', '坐席', '审批单', 'AP-20260911-002', '提交审批', '快递费用 $8.40 · 易仓出库单 · S-20260911-0021', '10.20.3.27', False),
    ('09:30', '陈晨', '坐席', '审批单', 'AP-20260911-001', '提交审批', '额外赔偿 MX$889.00（≈ $49.39）· S-20260911-0020', '10.20.3.33', False),
    ('09:12', '王磊', '售后负责人', '导出', '登记台账', '导出 Excel', '筛选：9 月 · 全部店铺 · 12 行', '10.20.2.18', False),
    ('08:31', '张工', '生产厂对接人', '售后单', 'S-20260911-0018', '越权访问被拒', '该单属于生产厂 FQD（R-FT-01）', '58.211.20.6', True),
    ('08:02', '李婷', '坐席', '登录', '钉钉扫码', '登录', '会话有效期 7 天（无操作）', '10.20.3.27', False),
]
# P27 第一行（10:14 Gmail 恢复连接）展开后的完整前后值：(字段, 前, 后)
AUDIT_P27_EXPAND = [('状态', '连接异常', '已连接'), ('最近同步成功', '10:04', '10:14'), ('补拉', '—', '3 封来信（10:05–10:13 到达，SLA 按原到达时间）'),
                    ('触发', '连续 3 次失败', '第 4 次重试成功')]
# K18 管理员视角展开的一条：售后单设为已完成（财务字段对管理员显示「已隐藏」）：(字段, 前, 后, 是否财务字段)。
# 展开列出该单快照里前后任一侧有值的全部字段（状态与完成在前，其后按登记抽屉自上而下，费用之后是承担比例，最后是创建路径与登记人），
# 变化的标出；摘要「等 N 项」的 N 是变化的字段数（P27「第一阶段」，待办 30 用户确认 10-05）
def _same(k, v, fin=False):
    return (k, v, v, fin)


AUDIT_EXPAND_DEMO = {'at': '09-10 17:20', 'who': '王磊', 'obj': 'S-20260909-0016', 'action': '设为已完成',
                     'fields': [('状态', '进行中', '已完成', False), ('完成时间', '—', '09-10 17:20', False),
                                _same('处理方式', '寄配件'), _same('店铺', 'forcome.com'), _same('站点', 'US'), _same('订单号', '#1052'),
                                _same('客户', 'David Park'), _same('来源工单', 'T-20260908-0140'), _same('费用发生日', '2026-09-09'),
                                _same('负责人', '王磊'), _same('责任类型', '客户使用问题'), _same('配件 × 数量', 'FC-V2-HS02 × 1'),
                                _same('发货方', '易仓'), _same('承运方式', 'UPS Ground'), _same('寄出日期', '2026-09-09'),
                                _same('产品成本', '$2.60', True), _same('运费', '$6.80', True), _same('额外赔偿', '$0.00', True),
                                _same('其他', '$0.00', True), _same('承担比例', '三组均 FSH 100 / 工厂 0', True),
                                _same('创建路径', '手工登记'), _same('登记人', '王磊')]}

# K18 补充小样（第一阶段实现，待办 30 用户确认 10-05）：周敏 · 近 7 天看到的几种第一阶段记录。
# (时刻, 操作人, 角色, 对象类型, 对象, 动作, 变更摘要, 来源 IP, 越权, 等 N 项)；本例陈晨的店铺范围只有 Forcome Direct
AUDIT_P1_MORE = [
    ('09-11 10:21', '周敏', '客服主管', '导出', '审计日志', '导出 Excel', '筛选：今天（2026-09-11） · 12 行', '10.20.1.30', False, 0),
    ('09-10 17:20', '王磊', '售后负责人', '售后单', 'S-20260909-0016', '设为已完成', '状态：进行中 → 已完成', '10.20.2.18', False, 2),
    ('09-09 14:02', '王磊', '售后负责人', '售后单', 'S-20260909-0016', '新建登记', '状态：— → 进行中', '10.20.2.18', False, 21),
    ('09-08 16:40', '陈晨', '坐席', '店铺', 'forcome.com', '越权访问被拒', '店铺 forcome.com 不在授权范围内（R-ST-06）', '10.20.3.33', True, 0),
    ('09-07 11:05', '刘洋', '管理员', '店铺', 'forcome.mx', '编辑店铺', '进线邮箱：support@forcome.mx → support@forcome.mx、ventas@forcome.mx', '10.20.1.12', False, 0),
    # 改 163 企业邮箱的客户端授权码只记「已重新填写」，不记内容（D-28，待办 34）
    ('09-07 10:32', '刘洋', '管理员', '店铺', 'Forcome Auto', '编辑店铺', '进线邮箱 amz-auto@forcome.com：客户端授权码已重新填写', '10.20.1.12', False, 0),
]
# P27 导出的文件名（K5 的写法；今天、近 7 天、自定义分别为「审计日志_今天_0911」「审计日志_近7天_0905-0911」「审计日志_0901-0911」）
AUDIT_EXPORT_FILE = '审计日志_今天_0911.xlsx'

# ---------------------------------------------------------------- 站内通知（G10）：周敏，(时刻, 色调, 图标, 标题, 说明, 对象, 已读)
# 时刻：当天只写时:分，之前的写「月-日 时:分」（同 P27 时间列，待办 31 用户确认 10-06）
NOTIFICATIONS = [
    ('10:14', 'success', 'check_c', 'Gmail 已恢复', 'support@forcome.mx 已重新连接，补拉 3 封来信', 'P18 · Gmail', False),
    ('10:05', 'danger', 'alert', 'Gmail 连接异常', 'support@forcome.mx 连续 3 次失败，来信暂存', 'P18 · Gmail', False),
    ('10:02', 'warning', 'store', '未归属店铺来信', 'Tom Harris · amz-ca2@forcome.com 未登记', 'P04 · 未归属店铺', False),
    ('09:48', 'accent', 'approve', '新审批单', 'AP-20260911-004 · 李婷 · Shopify 改地址', 'AP-20260911-004', True),
    ('09:47', 'warning', 'store', '未归属店铺来信', 'Lucía Herrera · info@forcome.mx 未登记', 'P04 · 未归属店铺', True),
    ('09-10 18:12', 'accent', 'approve', '新审批单', 'AP-20260910-007 · 李婷 · 错发换发', 'AP-20260910-007', True),
]

# G10 补充小样（第一阶段实现，待办 05，2026-10-06 用户确认）：钉钉通讯录同步失败只提醒管理员（11.4、E-32），刘洋视角。
# 通讯录每个整点全量对账一次、失败不重试；连续失败的第 1 次「钉钉同步失败」、第 3 次（P18 钉钉卡转连接异常）「钉钉连接异常」，
# 之后不重复，恢复后不发。今天 08:00 之后的两次（09:00、10:00）都失败，同 K20（最近同步 08:00，同步延迟）；连接异常为 09-08 的一次。
DINGTALK_NOTIFICATIONS = [
    ('09:00', 'danger', 'alert', '钉钉同步失败', '通讯录同步失败，成员与部门保持上次结果，登录与权限不受影响', 'P18 · 钉钉', False),
    ('09-08 13:00', 'danger', 'alert', '钉钉连接异常', '通讯录连续 3 次同步失败，成员与部门保持上次结果，登录与权限不受影响', 'P18 · 钉钉', True),
]

# G10 补充小样⑤（第一期实现，待办 15，协调者 2026-10-07 决定）：管理员登记新店铺（或给店铺加进线邮箱）后，队列里收件地址匹配的来信
# 自动归位成工单，店铺范围包含该店铺的客服主管收到站内通知（只发站内，不发钉钉工作通知，11.4）；对象为归并成的工单号，点进 P04（P05 随待办 17）。
# 本例：刘洋登记 Forcome Direct CA（进线邮箱 amz-ca2@forcome.com），Tom Harris 的来信归位成新工单。
PLACED_NOTIFICATIONS = [
    ('10:16', 'success', 'store', '未归属店铺来信已自动归位', 'Tom Harris · amz-ca2@forcome.com 已归入 Forcome Direct CA', 'T-20260911-0041', False),
]
# AI 类通知（票 20 · v2.46，D-37；11.4 第 16-14、17-9、18-6、19-13 与等外部提醒各行）。不并进 NOTIFICATIONS（夹具读它）。
# 各条取自对应状态板的场景，时刻按各自画面：熔断同 K27 ⑤（订单查询 10:05）；待抽检同 I28（5 封）；AI 起草暂不可用同 I4（09-10 16:02 起）；
# 等外部提醒同 I24（WAIT_EXT_OLD）；待审核同 K12 / P16；知识缺口同 K13（KB_GAP_CLUSTERS）；过期同 P16「Q3 促销运费政策」；动作分级熔断同 K30 ④（09-16）。
AI_NOTIFICATIONS = {
    # 周敏（客服主管）
    'zhoumin': [
        ('09-16 15:05', 'danger', 'shield', '动作分级已熔断 · 修改订单 × 改地址', '24 小时内确认人撤销 3 / 8 = 38%，超过 30%，已降回主管审批', 'P19 · 动作分级', False),  # 同 K30 ④（v2.50）
        ('10:05', 'danger', 'shield', '自动发送已熔断 · 订单查询', '24 小时内需修改 4 / 11 = 36%，超过 30%，已降回待审草稿', 'P19 · 订单查询', False),
        ('09:48', 'danger', 'alert', '安全事故 · Ryan Cooper', '原文「it started to smoke」· 已转人工，优先级紧急，请指派负责人', 'T-20260911-0044', False),
        # 一步确认的抽检并进这一条（v2.52，D-42 ②）：昨天（09-10）还没有一步确认的格（09-11 16:40 才升档，TIER_ON），一步确认那一半为 0，不写
        ('09:30', 'accent', 'eye', '今日待抽检：自动发送 5 封', '昨天自动发送 31 封 · 一半随机，一半按 judge 低分等挑选', 'P04 · 待抽检', False),
        ('09:30', 'warning', 'eye', '抽检不足，请补抽', '发票与收据滚动 7 天只抽检 3 封，不足 5 封，暂不视为合格', 'P04 · 待抽检', True),
        ('09-10 15:10', 'warning', 'alert', '定向抽检连续 3 封需修改', '订单查询 · judge 低分挑中的 3 封都需修改，请看该意图的处理说明', 'P19 · 订单查询', True),
        ('09-10 09:30', 'success', 'check_c', '产品咨询已满足放开条件', '采纳率 91% · 样本 57 · 回归 5 / 5，可打开试运行', 'P19 · 产品咨询', True),
        ('09-08 09:30', 'warning', 'book', '知识条目 7 天后过期', 'Q3 促销运费政策 · 2026-09-15 到期，请更新或延长有效期', 'P16 · Q3 促销运费政策', True),
    ],
    # 赵倩（知识库负责人，也是审核人）：每天 09:30 待审核汇总（没有新增不发）；每周一 09:30 知识缺口周汇总
    'zhaoqian': [
        ('09:30', 'accent', 'book', '知识库待审核 4 条', '昨天新增 1 条 · FAQ 候选 2 条、✦ 缺口起草 1 条、✦ 种子起草 1 条', 'P16 · 待审核', False),  # 昨天（09-10）只有李婷的 FAQ 候选
        ('09-07 09:30', 'accent', 'spark', '上周新增知识缺口 5 个', '聚成 3 类 · 已 ✦ 自动起草 3 条', 'P16 · 知识缺口', True),
    ],
    # 陈晨（坐席，工单负责人）：进入「等外部」起每满 3 个工作日提醒一次；没有负责人时发客服主管
    'chenchen': [
        ('09-10 10:00', 'warning', 'clock', '等外部已满 3 个工作日', 'Daniel Brooks · 在等：平台申诉 · 已等 3 天', 'T-20260907-0063', False),
    ],
    # AI 持续不可用（16-14）：主备都不可用（未配置备用时即主模型不可用）连续超过 10 分钟，发管理员、客服主管；恢复只发站内
    'outage': [
        ('09-10 16:41', 'success', 'check_c', 'AI 起草已恢复', '已补出草稿 2 张', 'P26 · 模型调用', True),
        ('09-10 16:12', 'warning', 'alert', 'AI 起草暂不可用', '自 16:02 起，新来信先排队重试，仍不成功的转人工', 'P26 · 模型调用', True),
    ],
}

# ---------------------------------------------------------------- P25 模型（ADR 0012 及其 2026-10-24、2026-12-04 修订；票 21 实测）
# 用途, 名称, 主模型, 备用模型, 思考, 后台时限, 提示词版本, 状态, 近 24h 调用, 失败率, 成本
# 对话类用途主模型 deepseek-v4.1-flash，备用 gemini-3.5-flash（经网关；项目负责人 2026-12-04 同意境外上游，票 21）；
# judge 的主模型改为 gemini-3.5-flash（与起草不同上游，避免自评偏高），不设备用（verdict 由代码按硬伤推出）。
# 思考：按用途的开关（P25「推理强度」落为它）；界面触发的调用（换一版、让 AI 起草、手写回复的模型项检查）固定关思考并流式输出；
# 后台 draft 默认值待回归比较，比较前按关思考联调；其余用途先按模型默认。近 24h 成本合计 $3.60，与 P26「NewAPI 本月已用 $38.40」同一量级（9 月 1 日起约 10.4 天）。
MODEL_MAIN = 'deepseek-v4.1-flash'
MODEL_BACKUP = 'gemini-3.5-flash'
MODEL_USES = [
    ('translate', '译文', MODEL_MAIN, MODEL_BACKUP, '模型默认', '20s', 'v3', '正常', '162', '0.0%', '$0.38'),
    ('summarize', '摘要', MODEL_MAIN, MODEL_BACKUP, '模型默认', '30s', 'v2', '已切到备用 · 10:05', '74', '8.1%', '$0.22'),
    ('extract', '抽取', MODEL_MAIN, MODEL_BACKUP, '模型默认', '15s', 'v4', '正常', '9', '0.0%', '$0.03'),
    ('assess', '售后评估', MODEL_MAIN, MODEL_BACKUP, '模型默认', '60s', 'v2', '正常', '6', '0.0%', '$0.05'),
    ('triage', '分诊', MODEL_MAIN, MODEL_BACKUP, '模型默认', '30s', 'v6', '正常', '74', '0.0%', '$0.31'),
    ('draft', '草稿', MODEL_MAIN, MODEL_BACKUP, '关', '120s', 'v9', '正常', '86', '1.2%', '$1.84'),
    ('check', '回复检查', MODEL_MAIN, MODEL_BACKUP, '模型默认', '45s', 'v3', '正常', '118', '0.8%', '$0.52'),
    ('knowledge', '知识', MODEL_MAIN, MODEL_BACKUP, '模型默认', '60s', 'v2', '正常', '14', '0.0%', '$0.09'),
    ('judge', '评测', MODEL_BACKUP, '未配置', '模型默认', '120s', 'v1', '正常', '8', '0.0%', '$0.11'),
    ('embed', '嵌入', 'text-embedding-3-small', '—', '—', '10s', '—', '正常', '120', '0.0%', '$0.01'),
    ('rerank', '重排', 'Qwen/Qwen3-Reranker-8B', '—', '—', '10s', '—', '正常', '70', '0.0%', '$0.04'),
]
# 熔断示例：摘要主模型 5 分钟内超时 6 次熔断，已切到备用 gemini-3.5-flash，10:35 试探恢复主模型（ADR 0012 修订 2026-12-04「失败与降级」）
MODEL_BREAKER_DEMO = {'use': 'summarize', 'at': '10:05', 'why': '5 分钟内超时 6 次', 'probe': '10:35'}
# 备用模型的硬规则层（v2.52，D-42 ⑥）：只对 triage、draft、check 的备用（回归只覆盖回信流水线）；(结果, 日期)，结果为「已过」或「未过」（未过时备用停用）
MODEL_BACKUP_CHECK = {'triage': ('已过', '09-08'), 'draft': ('已过', '09-08'), 'check': ('已过', '09-08')}
# 响应返回的实际型号与配置名不一致（v2.52，D-42 ⑥）：(用途, 'main' / 'backup') → (实际型号, 首次看到)。
# 摘要 10:05 切到备用后，网关返回的实际型号是 gemini-3.6-flash（票 21 实测过上游把 3.5 的请求转到 3.6）；摘要不涉及意图，只记录、通知管理员
MODEL_DRIFT_DEMO = {('summarize', 'backup'): ('gemini-3.6-flash', '10:05')}
# P26 模型熔断卡「排队等 AI 的来信」（v2.52，D-42 ⑦）：在等模型重试的来信（本例 1 封草稿单次超时，1 分钟后重试）；为 0 时这一行不显示
AI_BACKLOG_DEMO = {'n': 1, 'earliest': '10:17'}
# 时限两档（ADR 0012 修订 2026-12-04）：后台按单次调用，界面一档坐席在等
MODEL_LIMITS_BG = 'triage 30 秒、draft 与补查后重新起草 120 秒、模型检查 45 秒、改写 60 秒，整条链路软上限 5 分钟'
MODEL_LIMITS_UI = '换一版 30 秒、让 AI 起草 45 秒、手写回复的模型项检查 15 秒'

# ---------------------------------------------------------------- P26 系统状态（技术方案第 10 节）
HEALTH = {
    'checked': '10:20', 'heartbeat': '10:20:05', 'backup': '03:10', 'wal': '10:19', 'drill': '07-15',
    # 数据源：(名称, 最近同步, 阈值, 状态)
    'sources': [('Gmail · %d 个邮箱' % sum(s['provider'] == 'Gmail' for s in STORES), CHANNEL_SYNC['Gmail'], '10 分钟', '已连接'),
                ('163 企业邮箱 · %d 个邮箱' % sum(s['provider'] == QIYE for s in STORES), CHANNEL_SYNC['163 企业邮箱'], '10 分钟', '已连接'),
                ('亚马逊订单 · SQS', CHANNEL_SYNC['SP-API'], '10 分钟', '已连接'),
                ('Shopify 订单', CHANNEL_SYNC['Shopify'], '10 分钟', '已连接'), ('积加', CHANNEL_SYNC['积加'], '10 分钟', '已连接'),
                ('17TRACK', '10:10', '5 小时', '已连接'), ('钉钉通讯录', CHANNEL_SYNC['钉钉'], '2 小时', '已连接'), ('汇率', '09-11 06:00', '1 天', '已连接')],
    # 队列：(任务, 等待, 进行中, 近 24h 失败, 最久等待)
    'queues': [('来信归并', 0, 1, 0, '—'), ('回复识别', 0, 0, 0, '—'), ('订单同步', 2, 1, 1, '40s'), ('动作执行', 1, 1, 3, '6m'),
               ('通知发送', 0, 0, 0, '—'), ('时限扫描', 0, 1, 0, '—')],
    # 外部调用（近 1 小时）：(系统 · 接口, 调用, 错误率, P95, 配额)
    'calls': [('SP-API · searchOrders', '64', '0.0%', '420ms', '令牌桶剩余 18 / 20'), ('Shopify · orders', '58', '0.0%', '310ms', '调用额度 92%'),
              ('积加 · 出库单', '22', '4.5%', '1.8s', '—'), ('Gmail · history.list', '24', '0.0%', '260ms', '—'),
              ('钉钉 · 工作通知', '17', '0.0%', '180ms', '本月 1,240 / 5,000'), ('17TRACK · 查询', '30', '0.0%', '650ms', '本月 3,100 / 10,000'),
              # 票 13 D37：发信与模型网关。发信配额写当天发信最多的那个邮箱；163 每日上限按先决条件 4b 实测值配置，1,000 为示例
              ('Gmail · messages.send', '9', '0.0%', '540ms', '今日 31 / 2,000 封'), ('163 企业邮箱 · SMTP 发信', '3', '0.0%', '820ms', '今日 12 / 1,000 封'),
              ('NewAPI · 模型调用', '34', '17.6%', '4.1s', '本月已用 $38.40')],  # 近 1 小时含摘要熔断前的 6 次超时（MODEL_BREAKER_DEMO）
}
# K26 外部调用记录（票 07 07-8，D-33 ⑧）：从 P18 163 企业邮箱卡「查看调用记录」进入，带该邮箱与「只看失败」
# (时间, 接口, 耗时, 返回的错误)
CALL_LOG_DEMO = {'channel': '163 企业邮箱 · %s' % QIYE_ISSUE['mailbox'], 'range': '近 24 小时', 'rows': [
    ('10:17:02', 'IMAP · 登录', '1.2s', '登录失败：授权码无效或未开启客户端登录'),
    ('10:12:01', 'IMAP · 登录', '1.1s', '登录失败：授权码无效或未开启客户端登录'),
    ('10:09:40', 'SMTP · 登录', '0.9s', '535 认证失败；这封回复进入待发队列'),
    ('10:07:01', 'IMAP · 登录', '1.3s', '登录失败：授权码无效或未开启客户端登录'),
    ('10:06:01', 'IMAP · 登录', '1.2s', '登录失败：授权码无效或未开启客户端登录'),
    ('10:05:00', 'IMAP · 登录', '1.4s', '登录失败：授权码无效或未开启客户端登录')]}

# ---------------------------------------------------------------- P19「处理说明」页签（K21）：「未收到与异常」
INTENT_GUIDE = {
    'intent': '未收到与异常', 'published': 'v4 · 09-08 周敏', 'draft': 'v5（未发布）', 'regress': (18, 20),
    # 发布门槛（两道门，ADR 0014 修订 2026-12-04 第二批）：回归样例跑 1 次，代码逐条判定的四项全过才能发布；judge 质量分只作与上一版的对比，不拦发布
    'regress_items': [('意图', 20, 20), ('方案与审批项', 18, 20), ('发送方式', 20, 20), ('硬规则', 20, 20)],
    'judge': ('4.1', 'v4', '4.3'),  # (本版均分, 上一版, 上一版均分)，5 分制
    # (段落, 正文, 店铺覆盖说明或 None)
    'sections': [
        ('适用与不适用', '适用：客户说没收到、轨迹停滞或超过预计送达、显示签收但本人没收到。不适用：已收到但商品损坏或发错（归「到货问题」）；还没发货想改地址或取消（归「修改订单」）。', None),
        ('处理步骤', '先按订单号查平台订单与物流轨迹；轨迹停滞满 5 天或超过预计送达视为异常；签收但客户说没收到时先要投递证明。', None),
        ('何时给哪种方案', '客户写明截止日期且查件来不及时先补发（报备快递费用）；否则先查件并承诺 2 个工作日内答复；高价值订单可提部分补偿。', 'Forcome Direct 覆盖：MX 站补发电池前先确认清关限制'),
        ('3 版草稿如何区分', 'A 先补发 · B 先查件再定 · C 部分补偿或部分退款；只有一种合理方案时只给 1 版并说明原因。', None),
        ('语气与禁忌', '先致歉再给方案；不写具体送达时刻；亚马逊渠道不留站外联系方式。', None),
    ],
    # 正反例（票 20 Question：适用 / 不适用条件与正反例）：(正例或反例, 来信原文, 判定)
    'examples': [('正例', "Tracking hasn't updated since Sep 5. Is the package lost?", '本意图 · 轨迹停滞'),
                 ('正例', 'It says delivered but there is nothing at my door.', '本意图 · 签收未收到'),
                 ('反例', "The box arrived crushed and the vacuum won't turn on.", '到货问题'),
                 ('反例', "Can I change the shipping address before it ships?", '修改订单')],
    'structured': [('需要的信息', '订单号；签收未收到需投递证明'), ('预取', '平台订单、物流轨迹（17TRACK）、易仓库存（积加）'),
                   ('允许的动作', '查件 · 补发（报备快递费用）· 部分补偿（额外赔偿）· 部分退款'),
                   ('前置条件', '补发：轨迹停滞满 5 天或超过预计送达；查件：有承运商单号；部分退款：不超过订单金额'),
                   ('默认发送方式', '待审草稿'), ('置信度阈值', '80%')],
    # 未通过的回归样例：(样例来源工单, 情形, 期望, 实际)
    'failed': [('T-20260905-0110', '客户写明 09-08 前要用，轨迹停滞 6 天', '先补发', '先查件'),
               ('T-20260902-0063', '签收但客户说没收到，未附投递证明', '先要投递证明', '直接补发')],
}
# 本周修改建议（19-8，K21 右栏）：✦ 每周一 09:30 按坐席修改、拒绝原因与意图纠正起草；每条写改哪一段、改成什么、依据哪几张工单；客服主管逐条采纳或忽略，
# 采纳后写进该意图的草稿版本，照常过回归、发布
GUIDE_SUGGEST = {'at': '09-07 09:30', 'basis': '上周 6 封修改、2 封拒绝、2 次意图纠正', 'items': [
    ('何时给哪种方案', '客户写明截止日期时，补发的承诺写「预计 X 日送到」，不写「保证」', '改承诺 3 封', ['T-20260903-0042', 'T-20260904-0118', '另 1 张']),
    ('适用与不适用', '补一句：显示签收、客户附了破损照片的，归「到货问题」', '意图纠正 2 次', ['T-20260905-0087', 'T-20260906-0021']),
    ('语气与禁忌', '先致歉的句子不超过一句，不重复道歉', '改语气 2 封', ['T-20260902-0063', '另 1 张']),
]}
# 回归样例列表与「待标注」（4.5，v2.53）：被拒草稿、知识缺口来源工单、意图判错来的样例先待标注；期望值按工单实际的最终处置预填，客服主管确认或改（K21 ④）
# (样例 · 工单, 来源, 情形, 状态, 加入日期)；本意图可用 20 条，待标注 3 条
REG_CASES = [
    ('T-20260909-0132', '被拒草稿', '轨迹停滞 7 天，客户 09-14 搬家前要用', '待标注', '09-09'),
    ('T-20260910-0166', '意图判错', '显示签收，客户说箱子是空的（判成了订单查询）', '待标注', '09-10'),
    ('T-20260908-0149', '知识缺口来源工单', '问 MX 站补发一般几天到', '待标注', '09-08'),
    ('T-20260905-0110', '回放样本', '客户写明 09-08 前要用，轨迹停滞 6 天', '可用', '08-28'),
    ('T-20260902-0063', '回放样本', '签收但客户说没收到，未附投递证明', '可用', '08-28'),
    ('T-20260903-0042', '正反例', "Tracking hasn't updated since Sep 5", '可用', '09-08'),
]
REG_LABEL = {'ticket': 'T-20260909-0132', 'customer': 'Nora Fischer', 'rejected': '李婷 09-09 10:12 拒绝 · 方案不对',
             'mail': "Tracking has been stuck for 7 days and I move out on Sep 14. Can you just send another one?",
             'draft': '先查件（AI 草稿 A 版）',
             'final': '李婷改写后提交审批 AP-20260909-014，周敏批准，10:40 回复已发出',
             'intent': '未收到与异常', 'items': ['补发 · 易仓 US · 整机黑色 ×1', '报备快递费用 $18.60'], 'mode': '待审草稿',
             'reply': ("Hi Nora,\n\nI'm sorry the package has been stuck for a week. We're sending a replacement today via UPS 2nd Day Air at no cost to you, "
                       "so it should reach you by Sep 12, before your move. We're also opening a trace with UPS on the original package.\n\nBest regards,\nForcome Support")}
INTENT_GUIDE_LIST = [(i, 'v4' if i == '未收到与异常' else 'v%d' % (2 + n % 3), i == '未收到与异常') for n, i in enumerate(
    ['产品咨询', '购买咨询', '批发与合作', '订单查询', '未收到与异常', '修改订单', '到货问题', '产品故障与使用问题', '退货与退款', '保修与配件购买', '发票与收据', '评价与反馈'])]

# ---------------------------------------------------------------- 设置「SLA」「标签库」「模板」（K22–K24）
SLA_OVERRIDES = {'amz-direct': None, 'amz-auto': None, 'shop-com': None, 'shop-mx': 12}  # None 为继承全局 24 小时
TAG_LIBRARY = [('路途急', '客户写明了出行或使用期限', 38, '已启用'), ('物流停滞', '轨迹停滞满 5 天或超预计送达', 52, '已启用'),
               ('差评风险', '来信提到差评、feedback 或投诉', 17, '已启用'), ('批发', '批量采购与合作询价', 6, '已启用')]
# (模板, 用途, 语言, 渠道, 适用店铺, 更新)
# 签名不再是一种模板（票 07 07-2）：签名只在 P18 店铺抽屉维护，模板页只有进展回复与通知
TEMPLATES = [('进展回复 · 英语', '进展回复', '英语', '全部', '全部店铺', '09-02'), ('进展回复 · 西班牙语', '进展回复', '西班牙语', '全部', 'Forcome Direct、forcome.mx', '09-02'),
             ('补发已寄出通知', '通知', '英语', '全部', '全部店铺', '09-05')]
# K24 模板的正文（合并期待办 12）：进展回复 · 英语取 SARAH_PROGRESS 的写法（不含承诺、金额与具体时刻，R-SL-05），变量用 {客户名} {订单号} {店铺名}
TEMPLATE_BODIES = {
    '进展回复 · 英语': "Hi {客户名}, thanks for your patience. We've received your message about order {订单号} and are working on it. "
                   "We'll update you with the next step as soon as we can.",
    '进展回复 · 西班牙语': 'Estimado/a {客户名}: gracias por su paciencia. Hemos recibido su mensaje sobre el pedido {订单号} y ya lo estamos revisando. '
                     'Le informaremos del siguiente paso lo antes posible.',
    '补发已寄出通知': "Hi {客户名}, the replacement for order {订单号} has shipped. You'll receive the tracking number in a separate email from {店铺名}.",
}


# ---------------------------------------------------------------- P15 / A11 / G7 演示
# A11（D-23，6.3、R-AP-06）：AP-20260911-002（09:35 李婷提交）提交后客户又来信。时刻在演示时刻 10:20 之后，
# 所以 P15（10:20）不出现提示，TICKETS 也不变；审批卡上的非阻断提示「提交后客户又来信 N 封」只在 StatesApproval A11 演示
AP_NEW_MAIL = {
    'AP-20260911-002': [{'at': '10:22', 'from': 'Marcus Lee',
                         'en': "Do I need to send the grey one back? There's no return label in the box.",
                         'zh': '灰色那台需要寄回吗？箱子里没有退货标签。'}],
}
# A11 时间线：① 周敏看到提示 → ② 批准、出库单创建成功并暂停（审批单已执行，子状态暂停待确认）、李婷视角 → ③ 李婷选择
A11_DEMO = {'view1': '10:23', 'approve': '10:24', 'outbound': '10:25', 'paused': '10:25', 'view': '10:26', 'choice': '照常发送', 'chosen': '10:27'}
# A11 补充小样 · 绑定回复发送失败（E-04 用尽，v2.54，D-44 ④）：10:25 出库单创建成功后发绑定回复，Gmail 返回错误（503），
# 按 1、5、15 分钟重试 3 次（10:26、10:31、10:46）仍失败，审批单进暂停待确认（原因：发送失败），站内通知发起人李婷
A11_FAIL_DEMO = {'first': '10:25', 'err': 'Gmail 返回错误（503）', 'retries': ['10:26', '10:31', '10:46'], 'paused': '10:46', 'view': '10:48'}
# GlobalStates G7 乐观锁冲突：赵倩（知识库负责人）编辑王磊负责的排查树条目时，王磊 10:18 先保存了一版
G7_OCC = {'record': next(k for k in KB if k[0] == '吸力下降排查'), 'by': '王磊', 'at': '10:18', 'field': '第 2 步',
          'mine': '取下 HEPA 滤芯，轻拍除尘后用冷水冲洗，晾干 24 小时再装回；滤芯发黄或破损直接更换。',
          'theirs_fields': '第 2 步、适用型号'}
# StatesInbox I18 第二张小图：生产厂来信正文（工单 T-20260911-0036，主题取 P1_EXTRA_TICKETS）
P1_FACTORY_MAIL = '附件为 9 月电池批次抽检报告，请查收。若有客诉涉及该批次，请回复本邮件告知订单号，我们安排追溯。'
# 直邮示例来信的正文（待办 17）：P05 直邮来信卡写粗体主题 + 正文，正文不能再是主题；其余示例工单回放时正文即主题
P1_LETTER_BODIES = {
    'T-20260911-0036': P1_FACTORY_MAIL,
    'T-20260909-0142': 'Hi, we run a car accessories shop in Austin and would like a quote for 200 units of the V2 vacuum. '
                       'Could you share the wholesale price and lead time?',
}


# ---- 第二阶段（D-25）演示
# ---------------------------------------------------------------- 第二阶段收件箱（StatesInbox I19）
# 第二阶段没有 AI 分诊与草稿，「分诊中」「待审草稿」「待审批」不出现（prd_b 6.1「第二阶段」）。演示时刻的工单映射为：
# 原待审草稿、待审批、转人工的都记为转人工（原因「人工处理」），其余沿用 TICKETS
P2_STATUS = {t['no']: ('转人工' if t['status'] in ('待审草稿', '待审批', '转人工') else t['status']) for t in TICKETS}
P2_REASON = '人工处理'
# 没有 AI 判定的紧急度：优先级默认「普通」，只按重复联系升级（R-TK-03，次数为 1 升一级）；Mateo Rivas 重复联系 1 次
P2_PRIORITY = {'T-20260902-0071': '高'}
# 挂在工单上的未结束审批单（工单号 → 审批单号）；系统发起的报备（AP-20260911-003）挂在售后单上，不算（prd_b 6.1 补充说明 2）
P2_OPEN_APPROVAL = {a['ticket']: a['no'] for a in APPROVALS if a['status'] == '待审批' and a['by'] != '系统'}


def p2_ticket(no):
    """第二阶段的工单视图：状态、优先级按上方映射，其余字段沿用 TICKETS。"""
    t = next(x for x in TICKETS if x['no'] == no)
    return dict(t, status=P2_STATUS[no], priority=P2_PRIORITY.get(no, '普通'))


def p2_segments():
    """I19 左栏四个分段的行（顺序同 INBOX_QUEUE_ORDER，按 SLA 剩余升序）：
    需处理 = 有未回复来信的未关闭工单（D-25；示例数据中未回复来信都在 SLA 计时中）；审批中 = 挂着未结束审批单；等待中 = 等客户 / 等内部 / 等外部；全部 = 未关闭。
    需处理与审批中可以重叠：已提交审批、来信还没回复的工单（Mateo Rivas、Marcus Lee）两个分段都列出。"""
    tk = {t['no']: t for t in TICKETS}
    allq = list(INBOX_QUEUE_ORDER)
    return {'需处理': [n for n in allq if P2_STATUS[n] not in ('已解决', '已关闭', '已合并') and _sla_minutes(tk[n]) is not None],  # 有未回复来信的未关闭工单
            '审批中': [n for n in allq if n in P2_OPEN_APPROVAL],
            '等待中': [n for n in allq if P2_STATUS[n] in ('等客户', '等内部', '等外部')],
            '全部': allq}


def p2_queue_counts():
    """I19 分段计数；收件箱导航角标 = 需处理（prd_b 4.1「第二阶段」）。"""
    return {k: len(v) for k, v in p2_segments().items()}


# I19 中栏：✦ 对话摘要（第二阶段的 AI 只有摘要与翻译，没有意图、情绪与风险判断）；回复框里李婷正在写的中文、英语译文与回译（R-LG-03）
P2_SARAH = {
    'summary': '9 月 3 日下单 V2 黑色，UPS 自 9 月 5 日无扫描，已超预计送达（9 月 9 日）。客户 9 月 15 日（周二）前要用，问包裹是否丢失。首次来信。',
    'reply_zh': 'Sarah 您好，很抱歉包裹一直没有更新。',
    'reply_en': "Hi Sarah, I'm sorry the tracking still hasn't updated.",
    'reply_back': 'Sarah 您好，很抱歉物流信息一直没有更新。',
}
# I19 右栏订单卡：亚马逊订单的平台镜像（SP-API 非受限角色，只有城市、州、国家）+ 积加补充的收件人（prd_c「收件箱第二阶段」）
# P05 Oliver Grant 的订单卡同样显示积加补充的收件人（票 12 · D9）
# 城市、邮编与订单镜像 AMAZON_ORDERS_P1 的 ship_to 一致（Sarah 在 Seattle, WA；Oliver 在 Toronto, ON M5V 2T6）
P2_SHIP_TO = {'113-4567890-1234567': {'city': 'Seattle, WA, US', 'name': 'Sarah Mitchell', 'address': '1847 N 45th St, Seattle, WA 98103',
                                      'phone': '+1 206-555-0193'},
              '204-5566778-9900112': {'city': 'Toronto, ON, CA', 'name': 'Oliver Grant', 'address': '355 King St W, Toronto, ON M5V 2T6',
                                      'phone': '+1 416-555-0147'}}

# ---------------------------------------------------------------- 人工提交审批（StatesInbox I20）：李婷在 Sarah Mitchell 工单上组织补发
INVENTORY[('FC-V2-BLK', '09-11 10:05')] = 12  # 易仓 US · V2 黑色整机（经积加查询）
P2_SUBMIT = {
    'ticket': 'T-20260910-0192', 'order': '113-4567890-1234567', 'warehouse': '易仓 US', 'sku': 'FC-V2-BLK', 'qty': 1,
    'carrier': 'UPS Next Day Air', 'stock_at': '09-11 10:05', 'approver': '周敏', 'limit_h': 4,
    'deadline': '%02d:%s' % (int(NOW[11:13]) + 4, NOW[14:16]),  # 演示时刻 + 4 小时（R-AP-03）
    # 绑定回复：从回复框带入（P2_SARAH 的首句）后写完，回复类型「结论性回复」
    'bound_zh': 'Sarah 您好，很抱歉包裹一直没有更新。我们会免费为您补发一台 V2，走 UPS 次日达，预计 9 月 14 日（周一）送到，赶得上您周二出行；原包裹我们也会向 UPS 发起查件。',
    'bound_en': ("Hi Sarah, I'm sorry the tracking still hasn't updated. We're sending you a free replacement V2 via UPS Next Day Air, "
                 "arriving Monday, Sep 14, in time for your Tuesday trip. We're also opening a trace with UPS on the original package."),
    'err_refund': 59.99,  # 校验态：另加的「亚马逊部分退款」误填 $59.99，超过订单金额 $49.99（E-25）
}

# 提交审批时一并发出进展回复（R-SL-05，票 20 补充修改，D-38）：草稿带出的审批项在提交时判断 SLA 剩余是否短于「审批剩余时限 + 动作预计执行时长」；
# Sarah Mitchell 剩 5h 40m，短于 4 小时审批加积加补发 4 个工作小时，命中：审批卡写「赶不上 SLA」，主按钮旁默认勾选「同时发出进展回复」。
# 正文取 K24「进展回复 · 英语」模板（不含承诺、金额与具体时刻，也不写动作）；I30 ⑤ 的 2 小时兜底用同一封
SARAH_PROGRESS = {
    'sla_due': '16:00',  # 09-10 16:00 来信 + 亚马逊 24 小时；演示时刻 10:20 剩 5h 40m
    'template': '进展回复 · 英语',
    'late_why': '审批 %s 截止，再加积加补发 4 个工作小时，晚于 SLA 截止 16:00；承诺补发的回复来不及在 SLA 内发出' % P2_SUBMIT['deadline'],  # 画面文字不带规则号（修-B19）
    'en': "Hi Sarah, thanks for your patience. We've received your message about order 113-4567890-1234567 and are working on it. "
          "We'll update you with the next step as soon as we can.",
    'zh': 'Sarah 您好，感谢您的耐心等待。您关于订单 113-4567890-1234567 的来信我们已经收到，正在处理，有进一步进展会尽快告诉您。',
    'sent_at': '10:21',  # 10:21 提交，5 秒撤销窗口结束后与审批单一起生效（I27）
}

# ---------------------------------------------------------------- 转售后确认（StatesInbox I21）
# 演示时刻之后：Olivia Turner 15:46 回信说滤芯早已清洗晾干、吸力仍弱，附照片与视频；李婷 15:52 转售后确认。
# 时刻在 NOW 之后，不改 TICKETS（P02 的 10:20 画面不变）；售后单号接在当天最后一张之后
P2_OLIVIA_FOLLOWUP = {
    'at': '15:46',
    'en': ("I'd already washed the filter on Wednesday and let it dry for a full day before I wrote to you. "
           "Suction is still weak, see the video. The photo is the filter after drying."),
    'zh': '我周三就把滤芯洗过并晾了一整天，然后才给你们写信的。吸力还是很弱，见视频。照片是晾干后的滤芯。',
    # (文件名, 类型, 说明)
    'attachments': [('IMG_4127.jpg', '照片', '晾干后的 HEPA 滤芯'), ('suction_test.mov', '视频 · 0:18', '吸口吸力测试')],
}
P2_ESCALATE = {
    'ticket': 'T-20260911-0031', 'at': '15:52', 'by': '李婷',
    'no': 'S-20260911-%04d' % (max(int(a['no'][-4:]) for a in AFTERSALES if a['no'][2:10] == '20260911') + 1),
    # 故障描述与涉及配件为 ✦ 抽取预填（extract 只读来信文字，D-29 ⑥）：只写来信里说了的事，不写「视频可见」之类看过附件才知道的内容（票 12 · D12）
    'desc': '用了几周后吸力明显下降。客户每次用后都清空集尘杯；滤芯清洗后晾干一整天，吸力仍弱。来信附吸力测试视频与晾干后的滤芯照片。',
    'checked': '已按排查树清洁滤芯并晾干 24 小时，吸力仍弱',
    'part': 'FC-V2-HF01',
    'prefill_at': '15:52', 'prefill_letters': 2,  # 打开弹窗时抽取，依据本工单 2 封来信（09:12、15:46）
    'sla_left': '23h 54m',  # 15:46 来信的内部目标 24 小时，15:52 时剩余
}


# ---------------------------------------------------------------- 收件箱与工单的补充小样（票 12：StatesInbox I22–I24 与 I4–I6、I20、I21 的补充小样，GlobalStates G7、G10）
# 「更多」菜单（票 06 ④）：坐席陈晨与客服主管周敏打开 Mateo Rivas 工单（转人工）的菜单；置灰项悬停写原因
MORE_DEMO = {'ticket': 'T-20260902-0071', 'escalated': '工单已是转人工', 'force_none': '没有其他人在编辑这张工单'}
# 改派（客服主管）：周敏把 Sarah Mitchell 的工单从李婷改派给陈晨；接手人只列店铺范围包含该店铺的在职坐席与客服主管
REASSIGN_DEMO = {'ticket': 'T-20260910-0192', 'from': '李婷', 'to': '陈晨（坐席）', 'options': ['陈晨（坐席）', '周敏（客服主管）']}
# 标记解决（票 06 ①）：陈晨把 Sofía Márquez（等客户）标记解决；7 天自动关闭从工单内最近一封来信起算（D-26 ②），撤销后回到等客户、计时取消
RESOLVE_DEMO = {'ticket': 'T-20260909-0128', 'close_at': '09-16 17:20'}
# 关闭原因（P01「关闭工单」）
CLOSE_REASONS = ['已解决', '客户未回复', '重复工单', '其他（填写）']
# 重新打开（P05）：已解决或关闭 30 天内可用，原因必填，工单回到分诊中
REOPEN_DEMO = {'ticket': 'T-20260904-0098', 'reason': ''}
# 新建工单（P04，AC-TK-16）：周敏在 P04 点「新建工单」，给 Olivia Turner 主动告知滤芯补货；发出后工单为等客户、不计 SLA
# （从 P06 客户档案「新建工单（预填该客户）」进入时店铺与客户已预填）
NEW_TICKET_DEMO = {'store': 'forcome.com', 'customer': 'Olivia Turner', 'order': '#1063', 'from': 'support@forcome.com',
                   'subject': 'Replacement HEPA filters are back in stock',
                   'body': "Hi Olivia, the replacement HEPA filter for your V2 is back in stock. If the suction is still weak after cleaning, reply here and we'll send one out."}
# 等外部（prd_b 6.1 补充说明 5）：李婷 10:24 发出 Sarah Mitchell 的 B 版（先查件再定），发送时选「等外部」并写在等谁「承运商查件」（演示时刻之后）
WAIT_EXT_DEMO = {'ticket': 'T-20260910-0192', 'waiting': '承运商查件', 'at': '10:24'}
# 等外部的跟进提醒（票 20 D-37）：进入等外部起每满 3 个工作日站内提醒负责人一次，直到离开；P04 SLA 列写「在等：X · 已等 N 天」（自然日）。
# 示例：09-07（周一）10:00 起等平台申诉，09-10 10:00 满 3 个工作日提醒陈晨；不进 TICKETS，P04 计数不变
WAIT_EXT_OLD = {'no': 'T-20260907-0063', 'subject': 'Charger arrived cracked, filed a claim with Amazon', 'customer': 'Daniel Brooks', 'status': '等外部',
                'waiting': '平台申诉', 'waited_days': 4, 'since': '09-07 10:00', 'reminded': '09-10 10:00', 'owner': '陈晨', 'sla_left': '已回复', 'sla_level': 'none'}
# P04 客户列的来源徽标（D-32 ①，StatesInbox I24 ① 局部表）：完整版里已登记生产厂的来信建工单转人工、不计 SLA（票 18 短路规则），
# 取第一阶段同一封生产厂来信（P1_EXTRA_TICKETS 的 FQD 品质部）作示例；不进 TICKETS，P04 计数不变
FACTORY_TICKET_DEMO = dict(next(t for t in P1_EXTRA_TICKETS if t['source'] == '生产厂'), status='转人工', owner='未分配')
# 执行失败（E-05，同 StatesApproval A5）：Marcus Lee 的 AP-20260911-002 批准后易仓出库单创建失败，工单保持待审批并标「执行失败」
EXEC_FAIL_DEMO = {'ticket': 'T-20260910-0195', 'approval': 'AP-20260911-002', 'at': '11:13'}
# 我方回复卡三种写法（票 06 ⑤）：坐席手写（陈晨 10:22 发出 Mateo Rivas 的进展回复）与系统外回复（09-09 09:30 有人直接在 forcome.mx 邮箱回复 Valeria Ríos）
MANUAL_REPLY_DEMO = {'by': '陈晨', 'via': 'amz-direct@forcome.com', 'at': '10:22', 'type': '进展回复',  # 坐席手写，不是 ✦ 兜底进展回复（修-B09）
                     'body': 'Estimado Sr. Rivas: revisé su caso personalmente. Le escribiré mañana antes del mediodía con una respuesta sobre su reembolso. Gracias por su paciencia.'}
OUTSIDE_REPLY_DEMO = {'from': 'support@forcome.mx', 'at': '09-09 09:30', 'ticket': 'T-20260909-0131',
                      'body': 'Hola Valeria, le recomendamos cambiar el filtro HEPA cada 3 a 6 meses, según el uso. Saludos, Forcome México'}
# 待发队列（E-02）：店铺邮箱连接中断时发出的邮件回复进待发队列，邮箱恢复后按提交顺序发出。
# 演示时刻之后：support@forcome.com 10:24 起连接中断，李婷 10:31 发送 Olivia Turner 的 A 版，排第 2（P02 的 10:20 画面没有中断，不受影响）
QUEUED_SEND_DEMO = {'ticket': 'T-20260911-0031', 'mailbox': 'support@forcome.com', 'since': '10:24', 'at': '10:31', 'pos': 2}
# 发送失败用尽重试（E-04）：10:21 首次失败，按 1、5、15 分钟重试 3 次仍失败（最后一次 10:42），通知发送人手动重试
SEND_EXHAUSTED_AT = '10:42'
# 发送结果不明（E-35，v2.53）：Sarah 的 B 版 10:21 发出时 Gmail 接口超时，10:23 按邮件编号在「已发送」里没有查到；不自动重发，等发送人确认（I5 ④）
SEND_UNKNOWN_DEMO = {'at': '10:21', 'mailbox': 'amz-direct@forcome.com', 'checked': '10:23'}
# 未发出 · 客户又来信（6.1 补充说明 8，v2.53）：李婷 10:21 发 B 版，Gmail 返回错误、1 分钟后重试；Sarah 10:22 又来信，重试前核对到，这封不发出（I5 ⑤）
HELD_SEND_DEMO = {'sent_at': '10:21', 'new_at': '10:22', 'by': '李婷',
                  'new_mail': "Actually, could you just refund me instead? I'd rather not wait for a trace."}
# 动作结果不明 · 核对后确认（E-35，v2.53）：陈晨发起、周敏批准的 Shopify 部分退款，10:03 提交时接口超时，10:04 对账没有查到；
# 退款不自动重提，生成「核对后确认」清单指派给发起人，4 个工作小时（A6 补充小样）
RECONCILE_DEMO = {'no': 'AP-20260911-007', 'ticket': 'T-20260911-0046', 'customer': 'Chloe Adams', 'store': 'forcome.com', 'site': 'US', 'order': '#1059',
                  'action': 'Shopify 部分退款', 'amount': '$64.00', 'by': '陈晨', 'submit_at': '10:03', 'check_at': '10:04', 'due': '14:04', 'left': '4 个工作小时',
                  'refund_no': '1029384756'}
# G10 补充小样：第二期起的工单类通知（11.4，二起），画面为 13:15（同 I9）
TICKET_NOTIFICATIONS = {
    'zhoumin': [
        ('11:15', 'danger', 'clock', '来信 SLA 已超时', 'Mateo Rivas · 亚马逊来信 09-10 11:15 到达，24 小时未回复', 'T-20260902-0071', False),
        ('12:05', 'warning', 'alert', '重复联系 2 次，已升为紧急', 'Sofía Márquez · 结论性回复后第 2 次来信', 'T-20260909-0128', False),
    ],
    'liting': [
        ('12:30', 'accent', 'box', '售后单需要回复客户', 'Laura Bennett · S-20260911-0018 单号已回传，已生成单号回复草稿', 'T-20260910-0201', False),
        ('10:42', 'danger', 'send', '回复发送失败', 'Sarah Mitchell · 3 次自动重试均失败，草稿已保留，请手动重试', 'T-20260910-0192', False),
    ],
}
# 工单待改派（票 13，D-33 ③，11.4）：李婷钉钉离职、自动停用（10:12），她负责的未关闭工单进入「未分配」；按店铺各发一条，
# 只发给店铺范围包含该店铺的在职客服主管；她发起的审批单随工单一并转交，写在说明末尾。售后单同时发「售后单待改派」（StatesAfterSales S15，v2.33）
_RESIGN_T = [t for t in TICKETS if t['owner'] == '李婷' and t['store'] == 'Forcome Auto' and t['status'] not in ('已解决', '已关闭', '已合并')]
_RESIGN_AP = [a['no'] for a in APPROVALS if a['by'] == '李婷' and a['ticket'] in [t['no'] for t in _RESIGN_T]]
REASSIGN_NOTICES = [
    ('10:12', 'warning', 'users', '工单待改派', '李婷已停用（钉钉离职），Forcome Auto 有 %d 张未关闭工单待分配负责人%s' % (
        len(_RESIGN_T), '；一并转交审批单 ' + '、'.join(_RESIGN_AP) if _RESIGN_AP else ''), 'P04 · 未分配', False),
    ('10:12', 'warning', 'users', '售后单待改派', '李婷已停用（钉钉离职），Forcome Auto 有 1 张进行中的售后单待分配负责人', 'P13 · 待分配', False),
]
# 全局搜索（票 06 ③）：周敏在顶栏搜「20260911」，按工单号、订单号、客户、售后单号分组，每组最多 5 条
SEARCH_DEMO = {'q': '20260911'}


# ---------------------------------------------------------------- 历史导入的单（StatesAfterSales S16，prd_b 6.5「历史导入的进行中单」，D-36）
# 三行都是登记表导入的单，单号按全局递增序号取在 0010 之前，不与流程单撞号（票 14 · D35）；协商与结算都为「不适用」（历史费用已在系统外结清）。
# (售后单号, 客户, 店铺与站点, 状态, 当前环节, 在等谁, 生产厂, 协商, 结算, 结算色调)
P2_MANUAL_ROWS = [
    ('S-20260901-0008', 'Chloe Martin', 'Forcome Auto · US', '进行中', '历史导入 · 待补登', '售后负责人 王磊', 'FQD', '不适用', '不适用 · 历史导入', 'muted'),
    ('S-20260901-0007', 'Liam Foster', 'forcome.com · US', '已完成', '已完成', '—', '—', '不适用', '不适用 · 历史导入', 'muted'),
    ('S-20260728-0002', 'Grace Kim', 'Forcome Auto · US', '已完成', '已完成', '—', 'FQD', '不适用', '不适用 · 历史导入', 'muted'),
]

# ---------------------------------------------------------------- 售后、审批与工厂的补齐（探路票 14，D-34）
# P23 报备规则的当前值：时限、提醒、超额阈值是「默认值，取 P23」（票 08-5），页面文字从这里取，不写死
FILING = {k: v for k, v, _ in FILING_RULES}
FILING_LIMIT = FILING['时限']  # 4 小时
FILING_REMIND = FILING['提醒'].replace('剩 ', '')  # 1 小时
FILING_OVER = FILING['超额补充报备'].split('超出报备 ')[1].split(' ')[0]  # 10%

# P08 寄配件的收件人（积加补充，E-34）：Ethan Brooks 08-19 下单，在积加补充收件人的一个月内；城市与订单镜像 ship_to（Columbus, OH）一致
AS_RECIPIENT = {'S-20260911-0022': {'name': 'Ethan Brooks', 'address': '2185 Neil Ave, Columbus, OH 43201', 'phone': '+1 614-555-0172'}}

# 生产厂无法供货（D-29 ④、票 08-1）：陈工对 S-20260911-0019 的询价点「无法供货」（演示时刻之后的画面）
UNABLE_DEMO = {'no': 'S-20260911-0019', 'at': '10:46', 'reason': '软管 FC-V2-HS02 已停产，厂内库存为 0，新批次最早 10 月底。'}
# 报价被退回（6.8「已退回」）：周敏 10:52 驳回 AP-20260911-003（S3）后，王磊 10:55 退回陈工的报价
RETURN_DEMO = {'no': 'S-20260911-0018', 'at': '10:55', 'by': '王磊', 'reason': '运费高于同线路均价 30%，请改走云途普货后重新报价。'}

# 结算异议与冲销（E-26、E-30）：陈工对 2026-09-FQD-B 有异议（未来画面）；王磊核对后与陈工改了 S-20260908-0015 的运费比例，批次照常确认，差额在 10 月批次冲销
DISPUTE_DEMO = {'batch': '2026-09-FQD-B', 'by': '陈工', 'at': '10-02 15:20', 'no': 'S-20260908-0015',
                'reason': 'S-20260908-0015 电池复检为运输途中受潮，运费不应由工厂承担，请改为成本各 50%、运费 FSH 100%。'}
REVERSAL_DEMO = {'batch': '2026-10-FQD-A', 'no': 'S-20260908-0015', 'from': '2026-09-FQD-B', 'old': 11.05, 'new': 4.90,
                 'reason': '复检为运输受潮，运费改由 FSH 承担（王磊与陈工 10-03 商定）'}

# 更新索赔结果（票 08-2，R-AS-08）：UPS 延误索赔赔付（未来画面）；赔付金额记「索赔回收」，不冲减售后成本
CLAIM_DEMO = {'no': 'S-20260902-0011', 'carrier': 'UPS', 'amount': 12.00, 'cur': 'USD', 'date': '2026-09-18'}

# 批量催办（票 08-9）：勾 3 张等审批 + 1 张等生产厂；假设 S-20260911-0020 在 09:50 已催过（1 小时内不再催）
# 手工新建的单在 P08 右栏（票 08-6）：示例假设李婷没有转售后确认，王磊 16:05 在 P07 手工新建，来源工单 T-20260911-0031；客户原话取 Olivia 15:46 的来信（P2_OLIVIA_FOLLOWUP）
MANUAL_NEW_DEMO = {'ticket': 'T-20260911-0031', 'at': '16:05', 'by': '王磊',
                   'desc': '客户已把滤芯洗过并晾干一整天，吸力仍弱，附视频；按滤芯故障处理，寄 HEPA 滤芯。',
                   'desc_no_ticket': '客户在 Shopify 订单备注里写集尘杯卡扣断了，没有来信；寄集尘杯。'}
URGE_DEMO = {'sel': ['S-20260911-0020', 'S-20260911-0021', 'S-20260911-0018', 'S-20260911-0019'], 'skipped': ['S-20260911-0020'], 'inner': 2, 'factory': 1}


if __name__ == '__main__':
    t = ledger_totals()
    for k, v in t.items():
        print(k, v)
    for a in AFTERSALES:
        print(a['no'], total(a), fsh_share(a), factory_share(a), a['settle'])
    print(cost_by_resp())
