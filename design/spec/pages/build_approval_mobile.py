# -*- coding: utf-8 -*-
"""ApprovalMobile.dc.html —— 主管手机审批 AM1–AM8（票 17 提案二，PRD v2.48，D-39；接入方式见 ADR 0003 修订 2026-12-04）。
只做「待我审批」列表（按截止时间排序）与单张审批单，从钉钉工作通知的「在钉钉中打开」进入；不做「我发起的」「人工操作清单」「已处理」、
执行日志与主应用其他页面，要看工单全文或修改审批项时写「请在电脑上打开」并附链接。可点控件不小于 44px；底部吸底「驳回」「批准」，
主操作只有一个主按钮；批准都弹底部确认层（同电脑端 A2），含不可逆动作的写明哪一步执行后不可撤回（AM3，D-20 ①）。手机框与顶栏同工厂工作台 F9（build_states_factory.m_bar）。
示例沿用 P15 的 AP-20260911-001（Mateo Rivas，报备额外赔偿 + SP-API 退款），时刻与 StatesApproval 的 A2、A10 对得上（data.MOBILE_AP）。"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui import *
from data import *
import build_states_factory as SF
import build_approval_kb_reports as P

VW = 408          # 变体宽：375 手机框 + 留白
PH = 760          # 手机视口高（AM2 画整页长图，其余画首屏）
M = MOBILE_AP
A = P.AP['AP-20260911-001']
CHIPS = {'AP-20260911-001': ('报备 · 额外赔偿', '动作 · SP-API'), 'AP-20260911-002': ('报备 · 快递费用', '动作 · 积加'),
         'AP-20260911-003': ('报备 · 快递费用', '动作 · 工厂工作台'), 'AP-20260911-004': ('动作 · Shopify Admin API',)}
PC_LINK = '要看工单全文或修改审批项，请在电脑上打开'


def mphone(inner, h=PH):
    """手机框（375 宽，同 F9）。h=None 为整页长图；给定 h 时是手机视口（顶栏与吸底栏固定，中间内容区滚动，见 scroll_area）。"""
    hh = 'height: %dpx;' % h if h else ''
    return '<div style="position: relative; width: 375px; %s box-sizing: border-box; border: 1px solid %s; border-radius: 24px; background: %s; display: flex; flex-direction: column; flex-shrink: 0; overflow: clip;">%s</div>' % (
        hh, T['line_strong'], T['canvas'], inner)


def scroll_area(inner, full=False):
    """顶栏与吸底栏之间的内容区。手机视口里它在原地滚动：视口外的内容用 overflow: clip 截掉，表示「往下滑还有」，不是排版溢出。"""
    sc = '' if full else ' flex: 1; min-height: 0px; overflow: clip;'
    return '<div style="padding: 12px 16px; display: flex; flex-direction: column; gap: 10px;%s">%s</div>' % (sc, inner)


def mbtn(t, kind='primary', ic=None, flex='1', disabled=False):
    """手机端按钮：高 44px（可点区域不小于 44px）。kind：primary · secondary · danger。手机上没有悬停，置灰的原因写在按钮上方一行。"""
    fg, bg, bd = {'primary': ('#ffffff', T['accent'], T['accent']), 'secondary': (T['ink'], '#ffffff', T['line_strong']),
                  'danger': ('#ffffff', T['bad_solid'], T['bad_solid'])}[kind]
    if disabled:
        fg, bg, bd = T['ink5'], T['subtle'], T['line']
    return '<div style="flex: %s; height: 44px; box-sizing: border-box; border-radius: 8px; border: 1px solid %s; background: %s; color: %s; display: flex; align-items: center; justify-content: center; gap: 6px; font-size: 15px; font-weight: 600; white-space: nowrap; padding: 0px 16px;">%s%s</div>' % (
        flex, bd, bg, fg, icon(ic, 16, fg, 1.9) if ic else '', t)


def sticky(btns, note=''):
    """底部吸底操作区：驳回（次按钮）+ 批准（唯一的主按钮）。"""
    n = '<div style="font-size: 12px; color: %s; line-height: 1.5; display: flex; align-items: flex-start; gap: 5px;">%s<span>%s</span></div>' % (T['ink3'], icon('lock', 13, T['ink4'], 2), note) if note else ''
    return '<div style="margin-top: auto; flex-shrink: 0; background: #ffffff; border-top: 1px solid %s; padding: 10px 16px 16px 16px; display: flex; flex-direction: column; gap: 8px; box-shadow: 0 -4px 12px rgba(16,24,40,0.06);">%s<div style="display: flex; gap: 10px;">%s</div></div>' % (
        T['line'], n, btns)


def acts(disabled=False):
    return mbtn('驳回', 'secondary', 'x', '0 0 112px', disabled) + mbtn('批准', 'primary', 'check', '1', disabled)


def top(title, sub=None, back=True, right=''):
    left = row((icon('chev_l', 20, T['ink2']) if back else '') + col(text(title, 16, T['ink'], 700) + (nowrap(sub, 12, T['ink3']) if sub else ''), 2), 6)
    return SF.m_bar(left, right)


def box(inner, gap=8, pad='12px 14px'):
    return '<div style="background: #ffffff; border: 1px solid %s; border-radius: 12px; padding: %s; display: flex; flex-direction: column; gap: %dpx;">%s</div>' % (T['line'], pad, gap, inner)


def sec(k, v, last=False):
    """单张审批单的一项：小标题 + 内容，自上而下排。"""
    return '<div style="display: flex; flex-direction: column; gap: 4px; padding: 10px 0px;%s">%s<div style="font-size: 14px; color: %s; line-height: 1.55;">%s</div></div>' % (
        '' if last else ' border-bottom: 1px solid %s;' % T['line2'], nowrap(k, 12, T['ink3'], 600), T['ink'], v)


def strip_(kind, title, sub):
    """状态横幅（手机版，同 P15 的锁行与超时写法）。kind：lock · danger · info · ok。"""
    fg, bg, bd, ic = {'lock': (T['ink2'], T['track'], T['line_strong'], 'lock'), 'danger': (T['bad'], T['bad_bg'], T['bad_line'], 'alert'),
                      'info': (T['info'], T['info_bg'], T['info_line'], 'info'), 'ok': (T['ok'], T['ok_bg'], T['ok_line'], 'check_c')}[kind]
    return '<div style="display: flex; align-items: flex-start; gap: 8px; background: %s; border: 1px solid %s; border-radius: 8px; padding: 10px 12px;">%s<div style="display: flex; flex-direction: column; gap: 2px;"><div style="font-size: 14px; font-weight: 600; color: %s;">%s</div><div style="font-size: 12px; color: %s; line-height: 1.5;">%s</div></div></div>' % (
        bg, bd, icon(ic, 16, fg, 2), fg if kind != 'lock' else T['ink'], title, T['ink2'], sub)


def channel_of(a):
    return channel('亚马逊' if a['store'].startswith('Forcome') else 'Shopify', a['site'], a['store'])


# ---------------------------------------------------------------- 单张审批单（字段自上而下：单号与类型 · 剩余与截止 · 金额 · 客户渠道店铺 · 发起人 · 关联单号 · 理由 · 报备 · 动作 · 绑定回复 · 批准后会发生什么）
def head_box(left='剩 ' + A['left'], level='normal', state_html=None, extra=''):
    tags = row(''.join(cat(c) for c in CHIPS[A['no']]), 6, wrap=True)
    due = state_html or row(sla(left, level, 12) + nowrap('截止 %s' % A['deadline'], 13, T['ink3']), 8)
    amt = col(nowrap('本单涉及', 11, T['ink4']) + row(nowrap('MX$889.00', 22, T['ink'], 700) + nowrap('≈ $49.39', 13, T['ink3']), 8, 'baseline'), 0)
    return box(between(nowrap(A['no'], 16, T['ink'], 700), '') + tags + due + amt + extra, 8)


def steps_after(compact=False):
    items = [('报备「额外赔偿 MX$889.00」转已批准', '售后单 S-20260911-0020 进入「执行付款」'),
             ('经 SP-API 退款 MX$889.00', '失败按 1、5、15 分钟自动重试 3 次；仍失败时陈晨可转人工操作清单'),
             ('退款成功后自动发出西班牙语绑定回复', None),
             ('在工厂工作台发起比例提案', '与退款并行，客户不等协商结果')]
    out = ''
    for i, (t, sub) in enumerate(items, 1):
        s_ = '<div style="font-size: 12px; color: %s; line-height: 1.5;">%s</div>' % (T['ink3'], sub) if sub and not compact else ''
        out += '<div style="display: flex; gap: 8px; align-items: flex-start;"><div style="width: 20px; height: 20px; border-radius: 999px; background: %s; color: %s; font-size: 11px; font-weight: 700; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">%d</div><div style="display: flex; flex-direction: column; gap: 1px;"><div style="font-size: 14px; color: %s; line-height: 1.5;">%s</div>%s</div></div>' % (
            T['accent_bg'], T['accent_ink'], i, T['ink'], t, s_)
    return col(out, 8)


def detail_box(view='中文译文'):
    reply = DRAFTS['mateo_bound_zh'] if view == '中文译文' else DRAFTS['mateo_bound_es']
    body = (sec('客户 · 渠道 · 店铺', row(nowrap(A['customer'], 14, T['ink'], 600) + channel_of(A), 8, wrap=True)) +
            sec('发起人', '%s · %s' % (A['by'], A['at'])) +
            sec('关联', '工单 %s · 售后单 %s' % (A['ticket'], A['aftersales'])) +
            sec('理由', '签收后不到一周故障；09-03 答应补发的电池一周多未到；客户要求退款并威胁差评。') +
            sec('责任 · 比例', row(cat('产品质量问题'), 0) + muted('建议三组均 FSH 0 / 工厂 100，报备通过后另行协商', 12)) +
            sec('报备', '额外赔偿 <b>MX$889.00</b>（≈ $49.39）' + muted('免退货全额退款 · 与下方退款为同一笔', 12)) +
            sec('动作', row('亚马逊退款 MX$889.00' + cat('SP-API'), 6) + muted('批准后自动执行；失败自动重试 3 次，仍失败可转人工操作清单', 12)) +
            sec('绑定回复', col(between(nowrap('西班牙语 · 退款成功后自动发出', 12, T['ink3']), seg(['中文译文', '原文'], view, 'sm')) +
                                (row(ai_badge('译文', 11), 0) if view == '中文译文' else '') + '<div style="font-size: 14px; color: %s; line-height: 1.6;">%s</div>' % (T['ink2'], reply), 6)) +
            sec('批准后会发生什么', steps_after(), last=True))
    return box(body, 0, '2px 14px')


def pc_box():
    return box(row(icon('panel', 16, T['ink3']) + muted(PC_LINK, 12), 6, 'flex-start') + row(link('复制电脑端链接', 13, 'copy'), 6), 6, '10px 14px')


def page(head, banner='', sticky_html='', view='中文译文', full=False):
    content = scroll_area(banner + head + detail_box(view) + pc_box(), full)
    return mphone(top('审批单', '待我审批 · 1 / 4', right=icon('more', 20, T['ink3'])) + content + sticky_html, None if full else PH)


# ---------------------------------------------------------------- AM1 待我审批列表
def list_card(a, first=False, left=None):
    """left：另一时刻的剩余时间（补充小样用）。"""
    no = a['no']
    amt = P.AP_AMOUNT.get(no)
    lt = '剩 ' + (left or a['left'])
    am = nowrap(amt.split('（')[0], 15, T['ink'], 700) if amt else nowrap('不涉及金额', 12, T['ink4'])
    return box(between(nowrap(no, 14, T['ink'], 700), row(sla(lt, P.left_level_of(lt)) + nowrap(a['deadline'], 12, T['ink3']), 6)) +
               row(''.join(cat(c) for c in CHIPS[no]), 6, wrap=True) +
               between(col(nowrap(a['customer'], 14, T['ink'], 600) + channel_of(a), 4), am, 'flex-end') +
               nowrap('发起人 %s %s' % (a['by'], a['at']), 12, T['ink3']), 6)


MANUAL_DIFF_AT = '11:25'  # AM1 补充小样：周敏再打开列表；AP-20260911-001 陈晨 11:20 回填（同 A7），002 已于 11:13 前批准


def left_at(deadline, now):
    m = (int(deadline[:2]) * 60 + int(deadline[3:])) - (int(now[:2]) * 60 + int(now[3:]))
    return '%dh %02dm' % (m // 60, m % 60)


def am1_diff():
    """定-03：回填差异待确认不上手机。列表标题的数量不含它们（电脑端角标照旧含），列表下另写一行请在电脑上处理。"""
    rest = [a for a in APPROVALS if a['no'] in ('AP-20260911-003', 'AP-20260911-004')]
    cards = ''.join(list_card(a, left=left_at(a['deadline'], MANUAL_DIFF_AT)) for a in rest)
    diff = box(row(icon('panel', 16, T['ink3']) + nowrap('另有 1 张回填差异待确认，请在电脑上处理', 13, T['ink2'], 600), 6), 6, '10px 14px')
    foot = row(icon('info', 14, T['ink4']) + muted('手机上只处理待我审批。我发起的、人工操作清单与已处理请在电脑上打开。', 12), 6, 'flex-start')
    ph = mphone(SF.m_bar(col(row(text('待我审批', 16, T['ink'], 700) + chip(str(len(rest)), 'accent', 11), 6) + nowrap('周敏 · 客服主管 · 按截止时间', 12, T['ink3']), 2)) +
                '<div style="padding: 12px 16px; display: flex; flex-direction: column; gap: 10px;">%s%s%s</div>' % (cards, diff, foot), 490)
    cap_ = '<div style="font-size: 12px; font-weight: 600; color: %s;">补充小样：%s 再打开列表，有 1 张回填差异待确认（AP-20260911-001，陈晨 11:20 回填，同 A7）</div>' % (T['ink2'], MANUAL_DIFF_AT)
    return cap_ + ph


def am1():
    cards = ''.join(list_card(a) for a in APPROVALS)
    foot = row(icon('info', 14, T['ink4']) + muted('手机上只处理待我审批。我发起的、人工操作清单与已处理请在电脑上打开。', 12), 6, 'flex-start')
    ph = mphone(SF.m_bar(col(row(text('待我审批', 16, T['ink'], 700) + chip(str(len(APPROVALS)), 'accent', 11), 6) + nowrap('周敏 · 客服主管 · 按截止时间', 12, T['ink3']), 2)) +
                '<div style="padding: 12px 16px; display: flex; flex-direction: column; gap: 10px;">%s%s</div>' % (cards, foot))
    return variant('AM1 待我审批列表', '按截止时间升序，每张卡写单号、剩余时间与截止时刻、类型标签、客户与渠道店铺、本单金额（原币）、发起人；整张卡可点（高度远大于 44px），进单张审批单。'
                   '只有这一个列表，没有页签与底部导航；剩余时间着色同 P15（> 1 小时灰、≤ 1 小时黄、已超时红）。'
                   '有回填差异待确认时，列表下另写「另有 N 张回填差异待确认，请在电脑上处理」：手机上不处理它们，列表标题的数量不含它们，电脑端角标照旧含（v2.50，D-41 ②）。',
                   col(ph + am1_diff(), 10), VW, trigger='周敏在钉钉工作通知「新审批单」上点「在钉钉中打开」后返回列表（%s）；钉钉内免登，无需另外登录。' % M['open_at'])


# ---------------------------------------------------------------- AM2 单张审批单
def m_addr(diff):
    """手机上的原新地址逐项对比：一项一行，改动项原值删除线、新值高亮（写法同 P15 AP-004 的地址对比，竖排适配 375 宽）。"""
    out = ''
    for k, old, new in diff:
        if old != new:
            v = ('<span style="color: %s; text-decoration: line-through;">%s</span>' % (T['ink4'], old) + icon('arrow_r', 12, T['ink4'], 2) +
                 '<span style="background: %s; color: %s; font-weight: 600; border-radius: 4px; padding: 0px 4px;">%s</span>' % (T['accent_bg'], T['accent_ink'], new))
        else:
            v = '<span style="color: %s;">%s</span>' % (T['ink3'], new)
        out += row(nowrap(k, 12, T['ink4']).replace('white-space: nowrap;', 'white-space: nowrap; width: 32px; flex-shrink: 0;', 1) +
                   '<div style="display: flex; align-items: center; gap: 4px; font-size: 13px; flex-wrap: wrap;">%s</div>' % v, 8)
    return col(out, 4)


def am2_addr():
    """AM2 补充小样（定-02）：改地址单 AP-20260911-004 的动作行写原新地址逐项对比与积加发货状态。"""
    a = [x for x in APPROVALS if x['no'] == 'AP-20260911-004'][0]
    act = (row('Shopify 订单 #1057 改收货地址' + cat('Shopify Admin API'), 6, wrap=True) + m_addr(PRIYA_ADDRESS_DIFF) +
           row(chip('积加发货状态：未发货', 'success', 11, 'check_c'), 0) + muted('批准后自动执行；成功后发出英语绑定回复', 12))
    body = box(sec('客户 · 渠道 · 店铺', row(nowrap(a['customer'], 14, T['ink'], 600) + channel_of(a), 8, wrap=True)) + sec('动作', col(act, 6), last=True), 0, '2px 14px')
    ph = mphone('<div style="padding: 12px 16px; display: flex; flex-direction: column; gap: 10px;">%s</div>' % body, None)
    cap_ = '<div style="font-size: 12px; font-weight: 600; color: %s;">补充小样：改地址单 AP-20260911-004（Shopify #1057）的动作行</div>' % T['ink2']
    return cap_ + ph


def am2():
    ph = page(head_box(extra=row(chip('你正在处理 · 其他审批人只读', 'muted', 11, 'lock'), 6)), sticky_html=sticky(acts()), full=True)
    return variant('AM2 单张审批单',
                   '自上而下：单号与类型标签；剩余时间与截止时刻；本单金额（原币 + 折算美元）；客户 · 渠道 · 店铺；发起人与时刻；关联工单与售后单号；理由；责任 · 比例（例「产品质量问题 · 建议三组均 FSH 0 / 工厂 100，报备通过后另行协商」，v2.50）；报备行；动作行（每项写执行方式；改地址写原新地址逐项对比与积加发货状态，AM2 补充小样，v2.50）；'
                   '绑定回复（默认中文译文，可切原文）；「批准后会发生什么」。底部吸底「驳回」「批准」，可点区域不小于 44px，主按钮只有「批准」。'
                   '打开即加处理锁（R-AP-03），同电脑端。要看工单全文或修改审批项时写「%s」并给「复制电脑端链接」。本页为整页长图。' % PC_LINK,
                   col(ph + am2_addr(), 10), VW, trigger='周敏在钉钉工作通知「新审批单 · AP-20260911-001」上点「在钉钉中打开」（%s）。' % M['open_at'])


# ---------------------------------------------------------------- AM3 批准确认 · AM4 驳回原因（底部弹层）
def sheet(inner):
    handle = '<div style="width: 36px; height: 4px; border-radius: 999px; background: %s; align-self: center;"></div>' % T['line_strong']
    return ('<div style="position: absolute; inset: 0px; background: rgba(16,24,40,0.45); border-radius: 23px;"></div>'
            '<div style="position: absolute; left: 0px; right: 0px; bottom: 0px; background: #ffffff; border-radius: 16px 16px 23px 23px; padding: 8px 16px 16px 16px; display: flex; flex-direction: column; gap: 12px; box-shadow: %s;">%s%s</div>') % (
        SHADOW_LG, handle, inner)


def sheet_head(t, desc):
    return col(text(t, 17, T['ink'], 700) + muted(desc, 13), 4)


def am3():
    inner = (sheet_head('批准 AP-20260911-001？', '批准后按顺序执行；退款执行后不可撤回') + steps_after(compact=True) +
             col(mbtn('批准并退款', 'primary', 'check', '0 0 auto') + mbtn('取消', 'secondary', None, '0 0 auto'), 8))
    ph = page(head_box(), sticky_html=sticky(acts()))
    ph = ph[:-len('</div>')] + sheet(inner) + '</div>'
    return variant('AM3 批准确认', '批准都弹底部确认层（同电脑端 A2），按执行顺序列出批准后会发生的事；含不可逆动作（退款、取消等）的写明哪一步执行后不可撤回，主按钮写清结果「批准并退款」（D-20 ①）。'
                   '确认后进批准结果（AM8）。', ph, VW, trigger='在 AM2 点「批准」（%s）。' % M['approve_at'])


def am4():
    fld = field('驳回原因', textarea_box(None, '写清楚为什么驳回、发起人要怎么改', 'error', 96, '0 / 200'), True, error='请填写驳回原因')
    inner = (sheet_head('驳回 AP-20260911-001？', '报备额外赔偿 MX$889.00 · Mateo Rivas · 发起人陈晨') + fld +
             muted('驳回后陈晨收到通知，绑定回复不会发出；工单回到提交前的状态，售后单退回「待确认」（R-AP-07）。', 12) +
             col(mbtn('驳回', 'danger', 'x', '0 0 auto') + mbtn('取消', 'secondary', None, '0 0 auto'), 8))
    ph = page(head_box(), sticky_html=sticky(acts()))
    ph = ph[:-len('</div>')] + sheet(inner) + '</div>'
    ts = toast('success', '已驳回 AP-20260911-001', '陈晨会在撤销窗口结束后收到通知', undo=5, remain=4).replace('width: 360px;', 'width: 343px;')
    rest = ''.join(list_card(a) for a in APPROVALS[1:3])
    after = mphone(SF.m_bar(col(row(text('待我审批', 16, T['ink'], 700) + chip('3', 'accent', 11), 6) + nowrap('周敏 · 客服主管 · 按截止时间', 12, T['ink3']), 2)) +
                   '<div style="padding: 12px 16px; display: flex; flex-direction: column; gap: 10px;">%s</div>' % rest +
                   '<div style="position: absolute; left: 16px; bottom: 16px;">%s</div>' % ts, 440)
    cap_ = '<div style="font-size: 12px; font-weight: 600; color: %s;">提交后：回到列表，浮层 5 秒内可撤销</div>' % T['ink2']
    return variant('AM4 驳回原因', '只收集原因（必填），不再追问「确定吗」；未填就点「驳回」时文本框报错「请填写驳回原因」。提交后直接驳回、回到列表，浮层给 5 秒撤销（同 A3、G5），'
                   '撤销窗口结束后发起人才收到通知。', col(ph + cap_ + after, 10), VW, trigger='在 AM2 点「驳回」，未填原因直接提交；下方为填好原因提交后的列表。')


# ---------------------------------------------------------------- AM5 处理锁只读 · AM6 已超时 · AM7 已被他人处理 · AM8 批准结果与「下一张」
def am5():
    lk = strip_('lock', '%s正在处理 · %s 起' % (M['lock_by'], M['lock_at']), '你现在只读；%s关闭或 10 分钟无操作后释放，释放后按钮自动恢复。' % M['lock_by'])
    ph = page(head_box('剩 55m', 'warning'), lk, sticky(acts(True), '%s正在处理这张单，暂不能批准或驳回' % M['lock_by']))
    return variant('AM5 处理锁只读', '处理锁照 R-AP-03：他人持锁时只读，顶部写「谁正在处理 · 何时起」；手机上没有悬停，按钮置灰的原因写在按钮上方一行。锁释放后按钮自动恢复。',
                   ph, VW, trigger='剩 1 小时后王磊（备用审批人）%s 从提醒点开，周敏 %s 已打开这张单（同 A10）。' % (M['view_at'], M['lock_at']))


def am6():
    bn = strip_('danger', '已超时 20m · 截止 %s' % A['deadline'], '已通知发起人陈晨和其他有审批权的人。仍可批准或驳回，「已超时」标记保留用于统计。')
    ph = page(head_box('已超时 20m', 'danger'), bn, sticky(acts()))
    return variant('AM6 已超时', '倒计时红色「已超时 20m」，顶部红色横幅写截止时刻与已通知的人（同 A4）；按钮照常可用。',
                   ph, VW, trigger='周敏在钉钉工作通知「审批已超时」上点「在钉钉中打开」（%s）。' % M['timeout_at'])


def am7():
    bn = strip_('info', '这张单已由%s %s 批准' % (M['done_by'], M['done_at']), '你不用再处理。经 SP-API 退款执行中，结果写入执行日志。')
    ph = page(head_box(state_html=row(state('执行中') + nowrap('截止 %s' % A['deadline'], 13, T['ink3']), 8)), bn,
              sticky(mbtn('返回列表', 'secondary', None, '0 0 120px') + mbtn('下一张', 'primary', 'chev_r')))
    return variant('AM7 已被他人处理', '从旧通知点进来时这张单已被别人处理：顶部信息横幅写谁在何时处理、结果如何，状态胶囊替代倒计时；「驳回」「批准」换成「返回列表」「下一张」。驳回、撤回同样写明。',
                   ph, VW, trigger='另一种情形：剩 1 小时后王磊 %s 先批准，周敏 12:45 从「审批剩 1 小时」的通知点进来。' % M['done_at'])


def am8():
    ok = box(col('<div style="width: 44px; height: 44px; border-radius: 999px; background: %s; display: flex; align-items: center; justify-content: center;">%s</div>' % (T['ok_bg'], icon('check', 22, T['ok'], 2.4)) +
                 text('已批准 AP-20260911-001', 17, T['ink'], 700) + muted('报备转已批准；经 SP-API 退款执行中，成功后自动发出西班牙语回复。结果写入执行日志，失败会通知发起人陈晨。', 13), 8, 'align-items: center; text-align: center;'), 8, '20px 16px')
    nxt = col(nowrap('下一张 · 还有 3 张待审批', 12, T['ink2'], 700) + list_card(APPROVALS[1]), 8)
    ph = mphone(top('审批结果', None, back=False) + '<div style="padding: 12px 16px; display: flex; flex-direction: column; gap: 12px;">%s%s%s</div>' % (ok, nxt, pc_box()) +
                sticky(mbtn('返回列表', 'secondary', None, '0 0 120px') + mbtn('下一张', 'primary', 'chev_r')))
    return variant('AM8 批准结果与「下一张」', '批准确认后显示结果：成功图标、单号与执行状态；下方预告下一张（按截止时间），主按钮「下一张」直接打开它，「返回列表」回 AM1。没有下一张时写「待我审批已处理完」，只留「返回列表」。',
                   ph, VW, trigger='在 AM3 点「批准并退款」（%s）。' % M['approve_at'])


def build():
    vs = [am1(), am2(), am3(), am4(), am5(), am6(), am7(), am8()]
    rows_ = ''.join(grid(''.join(vs[k:k + 4]), template='repeat(4, %dpx)' % VW, gap=32, extra='align-items: start;') for k in range(0, 8, 4))
    leg = row(sla('剩 3h 10m', 'normal') + sla('剩 55m', 'warning') + sla('已超时 20m', 'danger') + state('执行中'), 6)
    return board('审批 · 手机端', '主管在钉钉手机上审批（AM1–AM8，票 17 提案二，v2.48，D-39）：只做「待我审批」列表与单张审批单，从三类钉钉工作通知（新审批单、剩 1 小时与已超时、审批催办）的「在钉钉中打开」进入，'
                 '钉钉内免登；375 宽单栏，可点控件不小于 44px。接入方式见 ADR 0003 修订（2026-12-04）。示例同 P15，演示时刻 %s（AM5–AM7 为当天稍后的画面）。' % NOW_LABEL,
                 col(rows_, 40), 1920, 800, leg)


if __name__ == '__main__':
    save('ApprovalMobile.dc.html', build())
    print('ok')
