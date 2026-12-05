# -*- coding: utf-8 -*-
"""P01 Main · P02 TicketEmail · P03 TicketEscalated（收件箱三栏）。"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui import *
from data import *
from inbox_parts import *


# ================================================================ P01 收件箱 · 亚马逊工单（李婷 · Sarah Mitchell）
SUMMARY_META = '09-10 16:01 生成 · 依据 1 封来信与订单物流'  # 对话摘要的「生成时间 · 依据」（R-AI-01，票 12 · D1）；I19 同一张工单共用


P01_HOVER = 1  # 画面演示：悬停「物流」事实依据芯片，正文引用句与右栏订单卡「最后扫描」一行同时高亮（16-10）


def p01_middle():
    t = SARAH_T
    head = conv_head(t, '婷', actions=btn('内部备注', 'secondary', 'sm', 'message') + icon_btn('more', 'secondary', 28))  # 「合并」只在「更多」里（D-32 ②）
    # 摘要只写订单、物流与期限；情绪与风险信号只在 ✦ AI 分析卡（各出现一次，票 20 · AI-D08）
    summary = ai_summary('9 月 3 日下单 V2 黑色，UPS 自 9 月 5 日无扫描，已超预计送达（9 月 9 日）。客户 9 月 15 日前要用。', meta=SUMMARY_META)
    msg = sarah_msg()
    # 「换一版」带一句可选的中文指令（与 P03「让 AI 起草」同一部件，票 20 D-37）；不填直接点，步数不变
    tabs_html = ver_tabs(SARAH_VERSIONS, 'A', sarah_huan())
    reason = ai_reason(SARAH_REASON)
    # 不再写行内提示：两个置灰按钮悬停即说明原因；工具行右端放「回复类型」（R-TK-03，D-27）
    toolbar = between(draft_toolbar('English', False, media=False), draft_rtype('结论性回复'))
    ev = evidence(SARAH_KB, facts=SARAH_FACTS, hover=P01_HOVER)
    # 草稿带出的审批项点「提交审批」直接提交，浮层带 5 秒撤销（窗口结束后才建审批单、售后单并通知审批人）；I8 只留给 I20 人工提交（票 20 D-37）
    # R-SL-05（D-38）：Sarah 剩 5h 40m，短于 4 小时审批加积加补发 4 个工作小时——审批卡标「赶不上 SLA · 16:00 截止」，
    # 主按钮旁默认勾选「同时发出进展回复」（✦ 已按 K24 模板起草），随审批一起提交、同受 5 秒撤销；SLA 剩 2 小时的兜底起草（I30 ⑤）这里不出现
    foot = act_foot(btn('提交审批', 'primary', 'md', icon_right='arrow_r') + progress_opt(), note=SUBMIT_NOTE)
    # 正文「会做」的查件对应「发出后要做的事」一行（不需审批，票 20 D-37）；正文右上角「并排 / 原文 / 译文」只读对照
    dc = draft_card(SARAH_AI['meta'], tabs_html + reason, toolbar, sarah_body(legend=True, compact=True, hover=P01_HOVER, view=text_view('原文')), ev, check_row(),
                    sarah_approval(compact=True) + sarah_todo(), foot, gap=3)
    return middle(head, summary + msg + dc, pad='6px 20px', gap=4)


def cust_sec(name, av, email, summary, basis):
    """右栏「客户」卡：头像 + 姓名 + 邮箱 / ✦ AI 摘要（生成时间 · 依据）。P01–P03 共用。"""
    return rsec('客户', col(row(avatar(av, 'customer', 32) + col(text(name, 13, T['ink'], 700) + ellipsis(email, 12, T['ink3']), 0, 'min-width: 0px;'), 10) +
                          ai_note('<span style="color: %s; font-weight: 700;">✦ </span>%s<div style="font-size: 11px; color: %s; margin-top: 2px;">%s</div>' % (
                              T['accent'], summary, T['ink4'], basis)), 10),
                extra=link('客户档案', 12, 'chev_r'))


def p01_right():
    ident = SARAH['identities'][0]
    cust = cust_sec('Sarah Mitchell', 'SM', ident[1], SARAH['summary_short'], SARAH['summary_basis'])
    o = SARAH['orders'][0]
    # 悬停草稿里的「物流」芯片时，订单卡「最后扫描」一行同时高亮（P01_HOVER，16-10：一步点开出处）
    scan = kv('最后扫描', '09-05 Louisville, KY')
    if P01_HOVER == 1:
        scan = '<div style="background: %s; border-radius: 6px; margin: 0px -6px; padding: 1px 6px; box-shadow: inset 2px 0px 0px %s;">%s</div>' % (T['accent_bg'], T['accent'], scan)
    order = rsec('订单', col(
        col(nowrap(o[0], 13, T['ink'], 700) + row(state('已发货') + chip('超预计送达', 'warning'), 4), 4) +
        col(kv('商品', 'V2 黑色 ×1 · $49.99 · FBM 易仓 US') +
            kv('承运商', '%s %s' % (ORDERS[o[0]]['carrier'], ORDERS[o[0]]['tracking'])) + scan +
            kv('预计送达', '09-09（已超 2 天）', 'warning'), 4), 8),
        extra=link('卖家后台', 12, 'external'))
    rel = rsec('关联售后 / 审批', '', extra=nowrap('暂无 · 提交审批时创建', 11, T['ink4']), collapsed=True)
    info = rsec('工单信息', '', extra=nowrap('亚马逊 24h SLA · 李婷', 11, T['ink4']), collapsed=True)
    return right_column(cust + order + rel + info + ai_analysis(SARAH_T['no']))


def p01(h=900):
    """h：状态板拿它作抽屉底图时可加高（StatesInbox I20），页面本身固定 900。"""
    body = three_col(queue_column('T-20260910-0192'), p01_middle(), p01_right())
    return app('liting', '收件箱', ['收件箱', '待处理', 'T-20260910-0192'], body, h=h)


# ================================================================ P02 收件箱 · 邮件工单（李婷 · Olivia Turner）
FILTER_SVG = ('<svg width="100" height="68" viewBox="0 0 112 76" fill="none" stroke-linecap="round" stroke-linejoin="round">'
              '<rect x="10" y="14" width="36" height="50" rx="6" fill="%(bg)s" stroke="%(s)s" stroke-width="1.6"></rect>'
              '<path d="M16 24h24M16 32h24M16 40h24M16 48h24M16 56h24" stroke="%(l)s" stroke-width="1.4"></path>'
              '<path d="M54 39h18" stroke="%(a)s" stroke-width="2"></path><path d="M66 33l6 6-6 6" stroke="%(a)s" stroke-width="2"></path>'
              '<rect x="80" y="18" width="24" height="42" rx="5" fill="#ffffff" stroke="%(s)s" stroke-width="1.6"></rect>'
              '<path d="M86 28c3 2 9 2 12 0M86 38c3 2 9 2 12 0M86 48c3 2 9 2 12 0" stroke="%(i)s" stroke-width="1.4"></path>'
              '</svg>') % {'bg': T['line2'], 's': T['ink3'], 'l': T['ink4'], 'a': T['accent'], 'i': T['info']}


def media_card():
    """草稿内嵌素材图卡：缩略图 + 名称 + 素材编号。"""
    thumb = '<div style="width: 112px; height: 72px; flex-shrink: 0; box-sizing: border-box; border-radius: 6px; background: %s; border: 1px solid %s; display: flex; align-items: center; justify-content: center; overflow: hidden;">%s</div>' % (
        T['subtle'], T['line'], FILTER_SVG)
    info = col(text('拆下并清洗 HEPA 滤芯', 13, T['ink'], 600) + muted('IMG-V2-014 · 图文版', 12) + row(chip('素材库', 'success', 10, 'check'), 4), 4)
    return '<div style="display: flex; gap: 10px; align-items: center; border: 1px solid %s; border-radius: 6px; padding: 6px; background: #ffffff; min-width: 0px;">%s%s</div>' % (
        T['line'], thumb, info)


def link_card():
    return '<div style="display: flex; gap: 10px; align-items: center; border: 1px solid %s; border-radius: 6px; padding: 8px 10px; background: %s; min-width: 0px;">%s<div style="display: flex; flex-direction: column; gap: 3px; min-width: 0px;"><div style="font-size: 13px; font-weight: 600; color: %s;">V2 filter care guide</div><div style="font-size: 12px; color: %s;">forcome.com/support/v2-filter</div>%s</div></div>' % (
        T['line'], T['subtle'], icon('link', 16, T['accent'], 2), T['accent_ink'], T['ink3'], row(chip('白名单', 'success', 10, 'check'), 4))


def olivia_body():
    steps = ''.join('<div style="display: flex; gap: 8px;"><div style="width: 16px; flex-shrink: 0; color: %s; font-weight: 600;">%d.</div><div>%s</div></div>' % (T['ink3'], i + 1, s)
                    for i, s in enumerate(DRAFTS['olivia_steps']))
    return body_box(paras(DRAFTS['olivia_A']) + '<div style="display: flex; flex-direction: column; gap: 2px;">%s</div>' % steps +
                    grid(media_card() + link_card(), 2, 10) + paras(DRAFTS['olivia_end']), gap=6, hint=EDIT_HINT, view=text_view('原文'))


# P02 客户卡取 data.OLIVIA；推荐理由与依据取 data.DRAFT_AI
OLIVIA_AI = DRAFT_AI['T-20260911-0031']


def p02_middle():
    t = TK['T-20260911-0031']
    head = conv_head(t, '婷')
    msg = customer_msg('Olivia Turner', 'Gmail · support@forcome.com · 09-11 09:12', MSG_IN['olivia_en'], '', text_view('原文'))
    # 三版按 16-8：A 先排查 · B 要照片或视频 · C 转售后确认；「换一版」带可选指令（票 20 D-37）
    tabs_html = olivia_tabs('A')
    toolbar = between(draft_toolbar('English', False, media=True, lib=True, lang_label=False), draft_rtype('排查步骤', 100))
    ev = evidence(OLIVIA_AI['knowledge'], facts=OLIVIA_AI['facts'])
    foot = act_foot(btn('发送', 'primary', 'md', 'send'), extra=nowrap('以 support@forcome.com 发出', 11, T['ink4']), note='发送后自动打开下一张')
    dc = draft_card(OLIVIA_AI['meta'], tabs_html + ai_reason(OLIVIA_AI['reason']), toolbar, olivia_body(), ev, check_row(), '', foot)
    return middle(head, msg + dc, pad='10px 20px', gap=8)


def p02_right():
    t = TK['T-20260911-0031']
    cust = cust_sec('Olivia Turner', 'OT', OLIVIA['email'], OLIVIA['summary'], OLIVIA['summary_basis'])
    order = rsec('订单', col(between(nowrap('#1063', 13, T['ink'], 700), state('已签收')) +
                           kv('商品', '%s · %s' % (ORDERS['#1063']['item'], ORDERS['#1063']['amount'])) + kv('下单', ORDERS['#1063']['date']) + kv('保修', '保修期内 · 已购买 %s' % ORDERS['#1063']['age'], 'success'), 4),
                 extra=link('Shopify 后台', 12, 'external'))
    rel = rsec('关联售后 / 审批', '', extra=nowrap('暂无', 11, T['ink4']), collapsed=True)
    # 工单信息默认折叠（发送方式移入 ✦ AI 分析的「发送方式」判定理由，16-9）；AI 分析在工单信息之后、排查树之前（三页通用顺序，S1）
    info = rsec('工单信息', '', extra=nowrap('Gmail · 内部目标 22h 52m', 11, T['ink4']), collapsed=True)
    tree = rsec('排查树路径', vsteps([('清洁并晾干 HEPA 滤芯', 'current'), ('检查集尘杯密封圈', 'todo'), ('检查软管与吸口是否堵塞', 'todo'),
                                   ('两轮仍未解决：转售后确认', 'todo')]), extra=nowrap('吸力下降排查 · 第 1 步', 11, T['ink3']), last=True)
    # P02 右栏放不下全部展开：✦ AI 分析默认折叠，标题行写判定结论（展开同 P01）
    ai = rsec('AI 分析', '', extra=nowrap('中性 · 未命中风险 · 09-11 09:12', 11, T['ink4']), collapsed=True, ai=True)
    return right_column(cust + order + rel + info + ai + tree)


def p02(h=900):
    """h：状态板拿它作弹窗底图时可加高（StatesInbox I21），页面本身固定 900。"""
    body = three_col(queue_column('T-20260911-0031'), p02_middle(), p02_right())
    return app('liting', '收件箱', ['收件箱', '待处理', 'T-20260911-0031'], body, h=h)


# ================================================================ P03 收件箱 · 转人工工单（陈晨 · Mateo Rivas）
MATEO_T = TK['T-20260902-0071']


def mateo_submitted():
    ap = APPROVALS[0]
    prev = DRAFTS['mateo_bound_es'].split('MX$889.00.')[0] + 'MX$889.00. …'
    head = between(row(icon('approve', 15, T['warn'], 2) + nowrap('已提交审批', 12, T['ink3']) + nowrap(ap['no'], 13, T['ink'], 700) + state('待审批') + sla('剩 ' + ap['left'], 'warning'), 8),
                   row(nowrap('陈晨 09:30 发起 · 等客服主管 周敏', 12, T['ink3']) + btn('撤回', 'secondary', 'sm'), 10))
    quote = '<div style="font-size: 12px; color: %s; line-height: 1.55; border-left: 2px solid %s; padding: 0px 0px 0px 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">%s</div>' % (T['ink2'], T['warn_line'], prev)
    body = col(
        '<div style="display: flex; gap: 28px;">%s%s</div>' % (kvline('报备', '额外赔偿 <b>MX$889.00</b>（≈ $49.39）· 免退货全额退款', 52),
                                                              kvline('动作', row(nowrap('亚马逊退款 MX$889.00', 13, T['ink']) + cat('SP-API'), 6), 28)) +
        kvline('绑定回复', col(quote + row(muted('Español · 退款成功后自动发出', 12) + link('展开全文与中文译文', 12, 'chev_d'), 12), 3), 52), 5)
    return card(head + body, pad='9px 14px', gap=7, tone='warning')


def zh_col(zh, stamp):
    """并排显示时的中文译文栏：首行 ✦ 标注「中文译文 · 生成时间 · 依据」（R-AI-01，票 12 · D1），下面是译文。"""
    return '<div style="color: %s; border-left: 1px solid %s; padding-left: 14px; display: flex; flex-direction: column; gap: 2px;">%s<div>%s</div></div>' % (
        T['ink2'], T['line'], ai_stamp('中文译文', stamp), zh)


def mateo_msg():
    two = grid('<div>%s</div>' % DRAFTS['mateo_in_es'] + zh_col(DRAFTS['mateo_in_zh'], '11:15 生成 · 依据西班牙语原文'),
               gap=14, template='minmax(0, 1.3fr) minmax(0, 1fr)')
    return customer_msg('Mateo Rivas', '亚马逊买家消息 · 09-10 11:15 · 第 2 封来信', two, '', seg(['并排', '原文', '译文'], '并排', 'sm'))


def ai_ask_row(value=None, disabled=None, at=None):
    """「让 AI 起草」一行（转人工工单的回复框顶部，16-6）：✦ + 可选指令输入「想让 AI 怎么写（可不填）」+ 按钮（与「换一版」共用 ai_ask 部件）。
    填了只出 1 版，不填按 R-DF-01 出 1–3 版；生成的草稿一律待审、不自动发送，来源记「坐席发起」。disabled：置灰原因（安全事故等，悬停说明）。"""
    return ai_ask(btn('让 AI 起草', 'secondary', 'sm', 'spark', disabled=bool(disabled), reason=disabled), value, disabled)


def progress_reply():
    why = '亚马逊站内信不支持图片和链接'
    tb = row(nowrap('回复语言', 12, T['ink3']) + select_box('Español', width='104px', h=28) + tg(True, '用中文写，自动译成西班牙语') + divider(True, 16) +
             btn('插入图片', 'secondary', 'sm', 'image', disabled=True, reason=why) + btn('插入链接', 'secondary', 'sm', 'link', disabled=True, reason=why) +
             row(icon('info', 13, T['ink4']) + nowrap('站内信不支持', 11, T['ink3']), 4), 8)
    zh = col(row(nowrap('中文（可编辑）', 11, T['ink3'], 600) + chip('✦ 自动起草 · 进展回复（取 K24 模板，不含承诺）', 'accent', 11), 6) + textarea_box(DRAFTS['mateo_progress_zh'], st='focus', h=72, counter='%d / 1000' % len(DRAFTS['mateo_progress_zh'])), 4)
    es = col(between(row('<span style="color: %s; font-weight: 700; font-size: 11px;">✦</span>' % T['accent'] + nowrap('西班牙语译文 · 将发送', 11, T['ink3'], 600), 4),
                     row(nowrap('10:20 生成 · 依据中文稿', 11, T['ink4']) + link('查看回译', 11), 8)) +
             '<div style="min-height: 72px; box-sizing: border-box; border: 1px solid %s; background: %s; border-radius: 8px; padding: 8px 10px; font-size: 13px; line-height: 1.5; color: %s;">%s</div>' % (
                 T['line'], T['subtle'], T['ink'], DRAFTS['mateo_progress_es']), 4)
    # 回复类型（R-TK-03）：插入进展模板后自动选「进展回复」；发送渠道说明放在这一行右侧，按钮行留给四个操作（「让 AI 起草」移到回复框顶部一行，16-6）
    rtype = reply_type_row('进展回复', '自动起草的进展回复 · 客户再来信不计重复联系', nowrap('经亚马逊买家消息以 Forcome Direct 发出', 11, T['ink4']))
    foot = draft_foot(btn('发送进展回复', 'primary', 'md', 'send') + btn('提交审批', 'secondary', 'md', 'approve') + btn('转售后确认', 'secondary', 'md', 'box') +
                      btn('转客服主管', 'secondary', 'md', 'handoff'))
    return card(ai_ask_row() + tb + grid(zh + es, 2, 12) + rtype + foot.replace('padding-top: 10px;', 'padding-top: 8px;', 1), pad='8px 16px', gap=5)


def p03_middle():
    t = MATEO_T
    head = conv_head(t, '晨', tags=[], actions=btn('内部备注', 'secondary', 'sm', 'message') + icon_btn('more', 'secondary', 28))
    # 横幅写命中来源与时刻（AI-D14）；平台风险属「命中后预先起草」的四类，参考草稿标「风险工单 · 仅供参考」，永不自动发送（票 18 重开的口径）
    risk = banner('danger', '命中风险信号：平台风险 · 差评威胁 · 已转人工',
                  '原文「…<b>dejar una reseña negativa</b>」· 关键词规则与模型 · 09-10 11:15；另：重复联系 1 次',
                  link('查看参考草稿', 12, 'chev_r'))
    hist = '<div style="display: flex; align-items: center; gap: 8px; padding: 0px 2px;">%s<div style="font-size: 12px; color: %s; flex: 1; min-width: 0px;">本工单 09-02 首次来信，已建售后单 <span style="color: %s; font-weight: 600;">S-20260903-0012</span>（电池，生产厂直寄运输中）</div>%s</div>' % (
        icon('history', 15, T['ink3']), T['ink2'], T['accent'], link('展开历史', 12, 'chev_d'))
    # R-SL-05（v2.46 D-37，v2.47 D-38）：提交审批时没有同时发出进展回复的，SLA 剩 2 小时兜底 ✦ 起草进展回复，转人工工单预填在回复框，由坐席审后发出
    warn = ('<div title="承诺退款的回复要在审批后才发出（R-SL-05）" style="display: flex; align-items: center; gap: 8px; background: %s; border: 1px solid %s; border-radius: 8px; padding: 3px 4px 3px 10px;">%s'
            '<div style="flex: 1; min-width: 0px; font-size: 12px; color: %s; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;"><b style="color: %s;">SLA 剩 55 分钟，审批还剩 3h 10m</b>：提交审批时未同时发出进展回复，✦ 已起草（下方），审后发出</div>%s</div>') % (
        T['warn_bg'], T['warn_line'], icon('clock', 14, T['warn'], 2), T['ink2'], T['warn'], '')
    return middle(head, risk + hist + mateo_msg() + mateo_submitted() + warn + progress_reply(), pad='8px 18px', gap=5)


def p03_right():
    cust = cust_sec('Mateo Rivas', 'MR', MATEO['email'], MATEO['summary'], MATEO['summary_basis'])
    o = ORDERS['302-8811234-9901122']
    order = rsec('订单', '', extra=nowrap('%s · %s 签收' % (o['amount'], o['delivered']), 12, T['ink3']), collapsed=True)
    AS = {a['no']: a for a in AFTERSALES}

    def as_card(no, st, line1, line2):
        return '<div style="border: 1px solid %s; border-radius: 6px; padding: 8px 10px; display: flex; flex-direction: column; gap: 3px;">%s%s%s</div>' % (
            T['line'], between(nowrap(no, 12, T['accent'], 700), st), text(line1, 12, T['ink'], 600), muted(line2, 12))
    a1, a2 = AS['S-20260903-0012'], AS['S-20260911-0020']
    rel = rsec('关联售后 / 审批', col(
        as_card(a1['no'], state(a1['status']), '%s寄件 · 运输中 · %s' % (PARTS[a1['part']], a1['tracking']), '比例协商待升级（内部，不影响客户）') +
        as_card(a2['no'], state(a2['status']), '全额退款 %s · 待审批' % a2['comp_orig'], '%s · 额外赔偿报备 · 等周敏' % a2['approval']), 8), extra=nowrap('2 张', 11, T['ink3']))
    # 情绪与语言移入 ✦ AI 分析（三页通用，S1）；工单信息只留重复联系
    info = rsec('工单信息', '', extra=nowrap('重复联系 1 次 · 陈晨', 11, T['warn']), collapsed=True)
    # 风险信号与原文已在中栏横幅；右栏放不下全部展开，✦ AI 分析默认折叠，标题行写判定结论（展开同 P01）
    ai = rsec('AI 分析', '', extra=nowrap('负面 · 平台风险 · 09-10 11:15', 11, T['ink4']), collapsed=True, ai=True)
    return right_column(cust + order + rel + info + ai)


def p03():
    body = three_col(queue_column('T-20260902-0071'), p03_middle(), p03_right())
    return app('chenchen', '收件箱', ['收件箱', '待处理', 'T-20260902-0071'], body)


if __name__ == '__main__':
    save('Main.dc.html', p01())
    save('TicketEmail.dc.html', p02())
    save('TicketEscalated.dc.html', p03())
    print('ok')
