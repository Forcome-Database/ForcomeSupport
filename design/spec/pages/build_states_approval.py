# -*- coding: utf-8 -*-
"""StatesApproval.dc.html —— 审批状态 A1–A12（A12 一步确认与事后抽检，v2.48，D-39）。手机审批另见 build_approval_mobile.py（ApprovalMobile）。"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui import *
from data import *
from common import scaled, mtable
import build_approval_kb_reports as P

VW = 880
S = 0.6111


def scrim_frame(bg_html, dlg, w=VW, h=550):
    return '<div style="width: %dpx; height: %dpx; position: relative; overflow: hidden; background: %s;">%s<div style="position: absolute; inset: 0px; background: rgba(16,24,40,0.45); display: flex; align-items: center; justify-content: center;">%s</div></div>' % (
        w, h, T['canvas'], bg_html, dlg)


def step_line(n, t, sub=None):
    s = '<div style="font-size: 12px; color: %s; line-height: 1.5;">%s</div>' % (T['ink3'], sub) if sub else ''
    return '<div style="display: flex; gap: 10px; align-items: flex-start;"><div style="width: 20px; height: 20px; border-radius: 999px; background: %s; color: %s; font-size: 11px; font-weight: 700; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">%d</div><div style="flex: 1; min-width: 0px; display: flex; flex-direction: column; gap: 1px;"><div style="font-size: 13px; color: %s; line-height: 1.5;">%s</div>%s</div></div>' % (
        T['accent_bg'], T['accent_ink'], n, T['ink'], t, s)


def exec_step(st, t, sub=None):
    ic = {'ok': icon('check_c', 16, T['ok_solid'], 2), 'fail': icon('x_c', 16, T['bad_solid'], 2), 'todo': icon('clock', 16, T['ink4'], 2)}[st]
    c = {'ok': T['ink'], 'fail': T['bad'], 'todo': T['ink3']}[st]
    s = '<div style="font-size: 12px; color: %s; line-height: 1.5;">%s</div>' % (T['ink3'], sub) if sub else ''
    return '<div style="display: flex; gap: 10px; align-items: flex-start;"><div style="padding-top: 1px;">%s</div><div style="flex: 1; min-width: 0px; display: flex; flex-direction: column; gap: 1px;"><div style="font-size: 13px; font-weight: 600; color: %s;">%s</div>%s</div></div>' % (ic, c, t, s)


# ---------------------------------------------------------------- A1 待我审批为空
def p15_empty():
    tabs_html = tabs([('待我审批', 0), ('我发起的', None), ('人工操作清单', 0), ('已处理', None)], '待我审批')  # 「已处理」不带数字（同 P15）
    note = row(icon('info', 14, T['ink4']) + nowrap('含报备的由客服主管审批，时限 %s' % FILING_LIMIT, 12, T['ink3']), 6)
    head = page_head('审批', None, note, tabs_html)
    em = card(empty('check_c', '没有待你审批的单', '新的审批单会出现在这里，并通过通知提醒你。今天已处理 4 张。', btn('查看已处理', 'secondary', 'md')), pad='40px 0px')
    left = col(em, 10, 'flex: 1; min-width: 0px;')
    log = card(col(P.exec_log(), 6), title='执行日志 · 今日', extra=link('全部日志', 12, 'chev_r'), pad='12px 14px', gap=10)
    right = col(log, 12, 'width: 372px; flex-shrink: 0;')
    body = head + '<div style="flex: 1; min-height: 0px; display: flex; gap: 16px; padding: 14px 24px;">%s%s</div>' % (left, right)
    return app('zhoumin', '审批', ['审批', '待我审批'], body, badges={'收件箱': 4})


def a1():
    return variant('A1 待我审批为空', '保留页签与执行日志；列表区空状态说明原因并给出「查看已处理」。导航「审批」角标消失。',
                   scaled(p15_empty(), 1440, 900, S), VW, trigger='待我审批的数量为 0（本例为全部处理完后的画面）。')


# ---------------------------------------------------------------- A2 批准确认
def a2():
    zh = '<div style="display: flex; align-items: center; gap: 6px; margin-top: 6px; padding: 5px 8px; border-radius: 6px; background: %s; min-width: 0px;">%s%s%s<div style="flex: 1; min-width: 0px; font-size: 12px; color: %s; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">%s</div></div>' % (
        T['subtle'], icon('chev_r', 13, T['ink3'], 2), nowrap('中文译文', 12, T['ink2'], 600), ai_badge('译文', 11), T['ink4'], DRAFTS['mateo_bound_zh'])
    quote = '<div style="font-size: 12px; color: %s; line-height: 1.55; border-left: 2px solid %s; padding-left: 10px; margin-top: 4px;">%s</div>%s' % (T['ink2'], T['accent_line'], DRAFTS['mateo_bound_es'], zh)
    body = col(label('批准后按顺序执行') +
               step_line(1, '报备状态更新为已批准：额外赔偿 <b>MX$889.00</b>（≈ $49.39，金额已在提交时计入台账）', '售后单 S-20260911-0020 进入「执行付款」') +
               step_line(2, '经 SP-API 退款 MX$889.00（Forcome Direct · MX）', '失败按 1、5、15 分钟自动重试 3 次；仍失败时陈晨可转人工操作清单') +
               step_line(3, '退款成功后，自动发出西班牙语绑定回复', quote) +
               step_line(4, '在工厂工作台发起比例提案：建议' + ratio_words([x for x in AFTERSALES if x['no'] == 'S-20260911-0020'][0]['ratios']), '与退款并行，客户不等协商结果'), 12)
    dlg = dialog('批准 AP-20260911-001？', body, btn('取消', 'secondary') + btn('批准并退款', 'primary', 'md', 'check'), 560, None,
                 '审批单转「执行中」，每一步的结果写入执行日志。')
    return variant('A2 批准确认', '批准执行不可逆，仍弹确认：按执行顺序列出批准后发生的动作与绑定回复，西语回复下带可展开的「中文译文」（✦ AI 翻译，默认折叠）；主按钮文案写清结果。确认后浮层「已批准 001，下一张 002」并自动展开下一张。',
                   scrim_frame(scaled(P.p15(), 1440, 900, S), dlg), VW, trigger='在待我审批卡片上点「批准」。')


# ---------------------------------------------------------------- A3 驳回
def a3():
    body = field('驳回原因', textarea_box(None, '写清楚为什么驳回、发起人要怎么改', 'error', 76, '0 / 200'), True, error='请填写驳回原因') + \
        muted('驳回后：陈晨收到通知，绑定回复不会发出；工单 T-20260902-0071 回到提交前的「转人工」；售后单 S-20260911-0020 退回「待确认」并锁定给陈晨，修改后重新提交时沿用同一单号。', 12)
    dlg = dialog('驳回 AP-20260911-001？', body, btn('取消', 'secondary') + btn('驳回', 'danger', 'md', 'x'), 480, 'danger', '报备额外赔偿 MX$889.00 · Mateo Rivas · 发起人陈晨')
    return variant('A3 驳回', '原因必填，未填就点「驳回」时文本框报错；弹窗写明驳回后工单回到提交前状态、售后单退回待确认（R-AP-07）。',
                   scrim_frame(scaled(P.p15(), 1440, 900, S), dlg), VW, trigger='点「驳回」。本例为未填原因直接提交后的画面。')


# ---------------------------------------------------------------- A4 审批超时
def a4():
    a = P.AP['AP-20260911-004']
    ch, sm = P.AP_SUMMARY['AP-20260911-004']
    notified = '<div style="display: flex; align-items: center; gap: 8px; background: %s; border: 1px solid %s; border-radius: 6px; padding: 7px 12px; font-size: 12px; color: %s;">%s<span><b style="color: %s;">13:48 已超时</b>，已通知：李婷（发起人）、王磊（售后负责人，同样可审批）。超时后仍可批准或驳回。</span></div>' % (
        T['bad_bg'], T['bad_line'], T['ink2'], icon('bell', 14, T['bad'], 2), T['bad'])
    c = P.ap_card_collapsed(a, ch, sm, None, None, '已超时 20m', notified, 'danger')
    other = P.ap_card_collapsed(P.AP['AP-20260911-003'], P.AP_SUMMARY['AP-20260911-003'][0], P.AP_SUMMARY['AP-20260911-003'][1], None, None, '已超时 27m', tone='danger')
    leg = row(sla('剩 3h 10m', 'normal') + nowrap('> ' + FILING_REMIND, 11, T['ink4']) + sla('剩 48m', 'warning') + nowrap('≤ ' + FILING_REMIND, 11, T['ink4']) +
              sla('已超时 20m', 'danger') + nowrap('超时', 11, T['ink4']), 6)
    frame = mini(col(between(nowrap('待我审批 · 14:08', 12, T['ink3'], 600), leg) + other + c, 10), VW, 384, pad='20px')
    return variant('A4 审批超时', '倒计时颜色：剩余 > %s灰、≤ %s黄（转黄的时刻跟随 P23 的「提醒」，与提醒备用审批人同一时刻）、已超时红。' % (FILING_REMIND, FILING_REMIND) + '超时后卡片红色描边并写明超时时刻与已通知的人；剩 1 小时时已同时提醒审批人与备用审批人王磊（R-AP-03，见 A10）。「已超时」只是标记，统计时保留。',
                   frame, VW, trigger='待审批超过时限（默认 %s，取审批单创建时 P23 的值；本例为 14:08 的画面）。' % FILING_LIMIT)


# ---------------------------------------------------------------- A5 执行失败
def a5():
    a = P.AP['AP-20260911-002']
    head = between(row(nowrap(a['no'], 14, T['ink'], 700) + cat('报备 · 快递费用') + cat('动作 · 积加'), 8),
                   row(state('执行失败') + nowrap('周敏 10:51 批准', 12, T['ink3']), 8))
    bn = banner('danger', '易仓出库单创建失败，已自动重试 3 次', '10:52 首次失败，按 1、5、15 分钟重试仍失败（最后一次 11:13）。积加返回：易仓出库单服务超时。绑定回复未发出。')
    steps = col(exec_step('ok', '报备快递费用 $8.40 已登记', '报备已批准 · 金额已在提交时计入台账 · S-20260911-0021') +
                exec_step('fail', '易仓创建售后出库单：易仓 US · 整机黑色 ×1', '4 次尝试均失败 · 11:13') +
                exec_step('todo', '发出英语绑定回复', '等积加回传已推送易仓且未缺货'), 10)
    foot = P.draft_like_foot(btn('重试', 'primary', 'md', 'refresh') + btn('转人工操作清单', 'secondary', 'md', 'handoff'),
                             nowrap('转人工后由你在积加手工创建易仓出库单，回填单号即视为成功', 12, T['ink3']))
    c = card(head + P.ap_meta(a) + bn + steps + foot, pad='14px 18px', gap=11, tone='danger')
    t = [x for x in TICKETS if x['no'] == 'T-20260910-0195'][0]
    inbox = card(row(icon('inbox', 15, T['ink3']) + nowrap('收件箱同步标记', 12, T['ink3'], 600) + divider(True, 12) + nowrap(t['no'], 13, T['ink'], 600) +
                     nowrap(t['customer'], 13, T['ink2']) + state('待审批') + chip('执行失败', 'danger', 11, 'alert') + spacer() +
                     nowrap('工单保持原状态，绑定回复未发出（AC-AP-12）', 12, T['ink3']), 8), pad='10px 16px')
    frame = mini(col(c + inbox, 10), VW, 462, pad='20px')
    return variant('A5 执行失败', '卡片顶部红色横幅写明失败的动作、重试次数与返回原因；逐项显示已成功 / 失败 / 未执行；发起人可「重试」或「转人工操作清单」。',
                   frame, VW, trigger='自动执行按 1、5、15 分钟重试 3 次后仍失败（发起人李婷的视角）。')


# ---------------------------------------------------------------- A6 / A7 人工操作清单回填
def manual_head():
    return between(row(icon('handoff', 16, T['ink2'], 2) + text('亚马逊退款 MX$889.00', 14, T['ink'], 700) + state('待操作'), 8),
                   row(sla('剩 4 个工作小时', 'warning') + nowrap('4 个工作小时 · 10:45 生成 · 14:45 截止', 12, T['ink3']), 8)) + \
        row(nowrap('AP-20260911-001', 12, T['accent'], 600) + nowrap('Mateo Rivas', 12, T['ink2']) + channel('亚马逊', 'MX', 'Forcome Direct') + nowrap('订单 302-8811234-9901122', 12, T['ink3']), 8)


def manual_steps(done=3):
    items = ['登录亚马逊卖家中心，切换到 Forcome Direct · MX', '订单 302-8811234-9901122 →「退款」', '全额退款 MX$889.00，备注填 AP-20260911-001', '提交后截图退款确认页']
    return col(''.join(checkbox('<span style="color: %s;">%d. %s</span>' % (T['ink'] if i >= done else T['ink3'], i + 1, t), i < done) for i, t in enumerate(items)), 10)


def upload_box():
    f = '<div style="display: flex; align-items: center; gap: 10px; border: 1px solid %s; border-radius: 6px; padding: 6px 10px; background: #ffffff;"><div style="width: 32px; height: 32px; border-radius: 4px; background: %s; display: flex; align-items: center; justify-content: center;">%s</div><div style="flex: 1; min-width: 0px; display: flex; flex-direction: column;"><div style="font-size: 12px; font-weight: 600; color: %s;">refund-302-8811234.png</div><div style="font-size: 11px; color: %s;">248 KB · 已上传</div></div>%s</div>' % (
        T['line'], T['line2'], icon('image', 16, T['ink3']), T['ink'], T['ink4'], icon('x', 14, T['ink4']))
    return col(f + '<div style="border: 1px dashed %s; border-radius: 6px; padding: 8px; font-size: 12px; color: %s; text-align: center;">拖入或点击上传，最多 3 张</div>' % (T['line_strong'], T['ink3']), 6)


def a6():
    form = col(field('外部单号', input_box('302-8811234-9901122-R1', st='focus', mono=True), True, hint='卖家中心退款记录里的退款编号') +
               field('退款金额', input_box('889.00', prefix='MX$', suffix='MXN', mono=True), True, hint='与审批金额 MX$889.00 一致') +
               field('截图', upload_box(), True), 12)
    foot = P.draft_like_foot(btn('回填完成', 'primary', 'md', 'check') + btn('暂存', 'secondary', 'md'), nowrap('回填完成即视为动作成功，西班牙语回复自动发出', 12, T['ink3']))
    body = '<div style="display: flex; gap: 20px;"><div style="flex: 1; min-width: 0px; display: flex; flex-direction: column; gap: 10px;">%s%s</div><div style="width: 1px; background: %s;"></div><div style="width: 380px; flex-shrink: 0;">%s</div></div>' % (
        label('操作步骤'), manual_steps(3), T['line2'], form)
    c = card(manual_head() + body + foot, pad='14px 18px', gap=12)
    frame = mini(c, VW, 504, pad='20px')
    return variant('A6 人工操作清单回填', '人工操作清单只作兜底：接口执行失败或暂无接口时生成。左侧逐步勾选，右侧回填外部单号、金额、截图（均必填）；金额与审批一致时给出确认提示。指派给发起人陈晨，4 个工作小时内完成，头部同时显示剩余时长与截止时刻（R-CL-01）。'
                   '下方为补充小样（v2.53，E-35）：动作结果不明的「核对后确认」——写明哪个动作、金额、提交时刻与对账没查到；「已生效」展开同样的回填，「确认未生效，重试」先二次确认。',
                   col(frame + a6_reconcile(), 0), VW, trigger='AP-20260911-001 批准后 SP-API 退款连续失败 3 次（亚马逊返回：订单已进入退货流程，不允许接口退款），陈晨点「转人工操作清单」，在卖家后台完成后回填。')


def a6_reconcile():
    """A6 补充小样（E-35，v2.53，D-43）：动作结果不明——提交时接口超时、对账没查到。退款与建售后出库单重做会造成损失，不自动重提，
    生成「核对后确认」清单指派给发起人：「已生效」展开回填（同 A6），「确认未生效，重试」先二次确认（会真的再执行一次）。"""
    r = RECONCILE_DEMO
    head = between(row(icon('handoff', 16, T['ink2'], 2) + text('%s %s' % (r['action'], r['amount']), 14, T['ink'], 700) + state('待操作') +
                       chip('结果不明 · 请核对', 'warning', 11, 'alert'), 8),
                   row(sla('剩 ' + r['left'], 'normal') + nowrap('4 个工作小时 · %s 生成 · %s 截止' % (r['check_at'], r['due']), 12, T['ink3']), 8)) + \
        row(nowrap(r['no'], 12, T['accent'], 600) + nowrap(r['customer'], 12, T['ink2']) + channel('Shopify', r['site'], r['store']) + nowrap('订单 ' + r['order'], 12, T['ink3']), 8)
    bn = banner('warning', '这笔退款可能已经生效，系统无法确认',
                '%s 经 Shopify Admin API 提交，接口超时没有返回结果；%s 按幂等键与订单 %s 的退款记录核对，没有查到这笔。为防重复退款，系统不会自动重试。' % (r['submit_at'], r['check_at'], r['order']))
    nums = grid(stat('动作', r['action']) + stat('金额', r['amount']) + stat('提交时刻', '09-11 ' + r['submit_at']) + stat('对账', '%s · 未查到' % r['check_at'], tone='warning'), 4, 12)
    steps = col(''.join(checkbox('<span style="color: %s;">%d. %s</span>' % (T['ink'], i + 1, t), False) for i, t in enumerate([
        '登录 Shopify 后台 %s，打开订单 %s' % (r['store'], r['order']),
        '看「退款」记录里有没有 09-11 %s 前后的 %s' % (r['submit_at'], r['amount']),
        '有：点「已生效」，回填退款编号与金额；没有：点「确认未生效，重试」'])), 10)
    foot = P.draft_like_foot(btn('已生效', 'secondary', 'md', 'check') + btn('确认未生效，重试', 'secondary', 'md', 'refresh'),
                             nowrap('已生效视为动作成功，后面的项继续执行、英语回复随后发出', 12, T['ink3']))
    c = card(head + bn + nums + col(label('核对步骤') + steps, 10) + foot, pad='14px 18px', gap=12)
    top = mini(c, VW, 444, pad='20px')
    form = col(field('退款编号', input_box(r['refund_no'], st='focus', mono=True), True, hint='Shopify 订单 %s「退款」记录里的编号' % r['order']) +
               field('退款金额', input_box(r['amount'].lstrip('$'), prefix='$', suffix='USD', mono=True), True, hint='与审批金额 %s 一致' % r['amount']) +
               field('截图', upload_box(), True), 12)
    filled = card(row(icon('check_c', 15, T['ok'], 2) + nowrap('点「已生效」：展开回填（同 A6）', 13, T['ink'], 600), 6) + form +
                  P.draft_like_foot(btn('回填完成', 'primary', 'md', 'check') + btn('取消', 'ghost', 'md'), ''), pad='14px 16px', gap=12)
    body = muted('重试会再向 Shopify 提交一次 %s 的退款（换新的幂等键），是真的再执行一次。如果原来那笔其实已经生效，客户会被退款两次。'
                 '请确认已在 Shopify 后台订单 %s 的退款记录里核对过。' % (r['amount'], r['order']), 13)
    dlg = dialog('确认这笔退款没有生效并重试？', body, btn('取消', 'secondary', st='focus') + btn('确认未生效，重试', 'danger', 'md', 'refresh'), 404, 'warning',
                 '%s · %s %s' % (r['no'], r['action'], r['amount']))
    pair = '<div style="display: flex; gap: 24px; align-items: flex-start; padding: 0px 20px 20px 20px; background: %s;"><div style="width: 392px; flex-shrink: 0;">%s</div><div style="flex-shrink: 0;">%s</div></div>' % (
        T['canvas'], filled, dlg)
    return cap('A6 补充小样（v2.53，E-35）· 动作结果不明：%s %s 提交时接口超时、对账未查到，生成「核对后确认」清单指派给发起人%s' % (r['action'], r['amount'], r['by'])) + top + \
        cap('左：点「已生效」展开回填，回填完成视为动作成功；右：点「确认未生效，重试」，二次确认写明会真的再执行一次，默认焦点在「取消」') + pair


def a7():
    form = col(field('外部单号', input_box('302-8811234-9901122-R1', mono=True), True) +
               field('退款金额', input_box('800.00', st='error', prefix='MX$', suffix='MXN', mono=True), True, error='回填金额 MX$800.00 与审批金额 MX$889.00 不一致') +
               field('差异说明', textarea_box('卖家中心只允许退商品金额 MX$800.00，运费 MX$89.00 需另走「运费退款」，已提交申请。', st='focus', h=64, counter='%d / 200' % len('卖家中心只允许退商品金额 MX$800.00，运费 MX$89.00 需另走「运费退款」，已提交申请。')), True), 12)
    warn = banner('warning', '提交后需原审批人周敏确认', '确认前该动作不算成功，西班牙语回复不会发出。')
    foot = P.draft_like_foot(btn('提交并请周敏确认', 'primary', 'md', 'send') + btn('暂存', 'secondary', 'md'), '')
    body = '<div style="display: flex; gap: 20px;"><div style="flex: 1; min-width: 0px; display: flex; flex-direction: column; gap: 10px;">%s%s%s</div><div style="width: 1px; background: %s;"></div><div style="width: 380px; flex-shrink: 0;">%s</div></div>' % (
        label('操作步骤'), manual_steps(4), warn, T['line2'], form)
    c = card(manual_head() + body + foot, pad='14px 18px', gap=12)
    frame = mini(c, VW, 504, pad='20px')
    return variant('A7 回填金额不一致', '金额框报错并写明两个金额；出现必填的「差异说明」；主按钮改为「提交并请周敏确认」（R-AP-08）。提交后清单为「差异待确认」。下方为补充小样（原审批人确认回填差异）。',
                   col(frame + a7_more(), 0), VW, trigger='回填金额与审批金额不同。')


# ---------------------------------------------------------------- A8 坐席视角
def a8():
    tabs_html = tabs([('我发起的', 2), ('人工操作清单', 0)], '我发起的')  # 坐席只有这两个页签（4.1）
    head = '<div style="background: #ffffff; padding: 14px 20px 0px 20px; border-bottom: 1px solid %s; display: flex; flex-direction: column; gap: 6px;">%s%s</div>' % (
        T['line'], between(text('审批', 18, T['ink'], 700), row(avatar('婷', 'green', 20) + nowrap('李婷 · 坐席', 12, T['ink3']), 6)), '<div style="margin-bottom: -1px;">%s</div>' % tabs_html.replace('border-bottom: 1px solid %s;">' % T['line'], 'border-bottom: 0px;">', 1))
    rows = []
    for no, what, withdrawn in (('AP-20260911-002', '报备快递费用 $8.40 + 易仓创建售后出库单', True), ('AP-20260911-004', 'Shopify #1057 改收货地址 · Shopify Admin API', False)):
        a = P.AP[no]
        rows.append([nowrap(no, 13, T['accent'], 600), col(text(a['customer'], 13, T['ink'], 600) + ellipsis(what, 12, T['ink3']), 1),
                     state('已撤回' if withdrawn else '待审批'),
                     nowrap('—', 12, T['ink4']) if withdrawn else sla('剩 ' + a['left'], P.left_level_of('剩 ' + a['left'])), nowrap(a['approver'], 12, T['ink2']),
                     btn('撤回', 'secondary', 'sm', disabled=True, reason='已撤回，可在浮层内撤销') if withdrawn else btn('撤回', 'secondary', 'sm')])
    tbl = mtable([('审批单', 'left'), ('客户与内容', 'left'), ('状态', 'left'), ('剩余', 'left'), ('审批人', 'left'), ('', 'right')], rows,
                 '128px minmax(0, 1fr) 72px 96px 140px 60px', py=10, bars={0: 'accent'})
    note = banner('info', '你发起的审批单只读', '批准前可以撤回：点「撤回」直接执行，5 秒内可撤销；撤回后工单回到提交前状态（一般为「待审草稿」，转人工工单仍为「转人工」），可修改后重新提交。')
    ts = '<div style="position: absolute; right: 20px; bottom: 14px;">%s</div>' % toast('success', '已撤回 AP-20260911-002', '工单 T-20260910-0195 回到「待审草稿」', undo=5, remain=4)
    frame = mini(head + '<div style="padding: 16px 20px; display: flex; flex-direction: column; gap: 12px;">%s%s</div>%s' % (note, tbl, ts), VW, 452)
    return variant('A8 坐席视角 · 撤回', '坐席没有「待我审批」「已处理」页签；「我发起的」只读。撤回可逆：不弹二次确认，直接执行并出现撤销浮层（5 秒倒计时，窗口内不自动消失），撤销后恢复「待审批」；人工操作清单页签显示指派给自己的待操作项。',
                   frame, VW, trigger='坐席李婷在「我发起的」点 AP-20260911-002 的「撤回」后 1 秒。')


# ---------------------------------------------------------------- A9 转给备用审批人
def a9():
    a = dict(P.AP['AP-20260911-001'], by='周敏')
    top = '<div style="display: flex; align-items: center; gap: 8px; background: %s; border: 1px solid %s; border-radius: 6px; padding: 7px 12px; font-size: 12px; color: %s;">%s<span><b style="color: %s;">备用审批人：王磊</b>　发起人周敏是团队唯一的客服主管，不能审批自己发起的报备，系统已转给你（R-AP-02）。</span></div>' % (
        T['accent_bg'], T['accent_line'], T['ink2'], icon('user', 14, T['accent'], 2), T['accent_ink'])
    c = P.ap_card_expanded(a, top=top)
    head = between(row(avatar('磊', 'amber', 20) + nowrap('王磊 · 售后负责人 · 待我审批', 12, T['ink3'], 600), 6), nowrap('按截止时间', 12, T['ink3']))
    frame = mini(col(head + c, 10), VW, 470, pad='20px')
    return variant('A9 转给备用审批人', '卡片顶部写明「备用审批人：王磊」与转来的原因；王磊按客服主管的权限审批这张含报备的单。周敏打开 P15 时这张单在「我发起的」，没有批准按钮（AC-AP-03、E-28）。下方为补充小样（店铺范围内无人可审）。',
                   col(frame + a9_scope(), 0), VW, trigger='团队只有一位客服主管周敏，且含报备的审批单由周敏本人发起（本例假设 AP-20260911-001 由周敏接手后提交）。')


# ---------------------------------------------------------------- A10 剩 1 小时提醒备用审批人 + 处理锁（R-AP-03）
def a10():
    a = P.AP['AP-20260911-001']
    ch = cat('报备 · 额外赔偿') + cat('动作 · SP-API')
    sm = '报备额外赔偿 MX$889.00（与退款为同一笔）+ SP-API 亚马逊退款；退款成功后自动发出西语绑定回复。'
    tl = APPROVAL_LOCK_DEMO  # 时间线：提醒 → 周敏视角 → 加锁 → 王磊进入
    remind = '<div style="display: flex; align-items: center; gap: 8px; background: %s; border: 1px solid %s; border-radius: 6px; padding: 7px 12px; font-size: 12px; color: %s;">%s<span><b style="color: %s;">%s 剩 %s</b>，已提醒审批人周敏，并同时提醒备用审批人王磊（钉钉工作通知）。两人都可审批，谁先打开谁加处理锁。</span></div>' % (
        T['warn_bg'], T['warn_line'], T['ink2'], icon('bell', 14, T['warn'], 2), T['warn'], tl['remind'], FILING_REMIND)
    c1 = P.ap_card_collapsed(a, ch, sm, None, None, '剩 58m', remind, 'warning')
    why = '周敏正在处理这张单，你现在只读'
    acts = row(btn('批准', 'secondary', 'sm', 'check', disabled=True, reason=why) + btn('驳回', 'secondary', 'sm', 'x', disabled=True, reason=why), 6)
    lk = P.lock_line('周敏正在处理 · %s 起' % tl['lock'], '你现在只读，按钮置灰，防止重复审批；周敏关闭或 10 分钟无操作后释放')
    c2 = P.ap_card_collapsed(a, ch, sm, None, None, '剩 55m', lk, None, acts)
    capf = lambda t: row(avatar(t[0], 'amber' if t[0] == '磊' else 'accent', 20) + nowrap(t[1], 12, T['ink3'], 600), 6)
    frame = mini(col(capf(('敏', '周敏 · 客服主管 · %s' % tl['view'])) + c1 + capf(('磊', '王磊 · 售后负责人（备用审批人）· %s' % tl['backup'])) + c2, 10), VW, 470, pad='20px')
    return variant('A10 剩 1 小时提醒备用审批人 + 处理锁（新增）', '剩 1 小时时倒计时转黄，同时提醒审批人与备用审批人王磊（R-AP-03）。审批单被打开即加处理锁：其他审批人看到「周敏正在处理 · 起始时刻」，批准、驳回置灰并说明原因（悬停可见），只读防重复审批。',
                   frame, VW, trigger='待审批剩 1 小时（%s）；随后周敏 %s 打开这张单，王磊 %s 从提醒进入。' % (tl['remind'], tl['lock'], tl['backup']))


# ---------------------------------------------------------------- A11 绑定回复暂停待确认（D-23，6.3、R-AP-06）
# 「暂停待确认」是审批单「已执行」之后、绑定回复发出之前的子状态（主状态为已执行）。
# 新来信 data.AP_NEW_MAIL 与时间线 data.A11_DEMO 都在演示时刻 10:20 之后，P15 不显示这条提示


def _left_at(a, hhmm):
    """某一时刻距审批截止的剩余时间（「剩 3h 12m」）。"""
    m = lambda t: int(t[:2]) * 60 + int(t[3:5])
    d = m(a['deadline']) - m(hhmm)
    return '剩 %dh %02dm' % (d // 60, d % 60) if d >= 60 else '剩 %dm' % d


def a11():
    no = 'AP-20260911-002'
    a, d = P.AP[no], A11_DEMO
    ch, sm = P.AP_SUMMARY[no]
    mails = AP_NEW_MAIL[no]
    mail = mails[-1]
    paused = chip('暂停待确认', 'warning', 11, dot=True)
    capf = lambda av, tone, t: row(avatar(av, tone, 20) + nowrap(t, 12, T['ink3'], 600), 6)
    # ① 审批人视角：卡头非阻断提示展开（不影响批准）
    c1 = P.ap_card_collapsed(a, ch, sm, left_text=_left_at(a, d['view1']), extra_body=P.new_mail_hint(no, expanded=True))
    # ② 发起人视角：审批单已执行，绑定回复暂停（子状态暂停待确认），二选一
    head = between(row(nowrap(no, 14, T['ink'], 700) + ch + state('已执行') + paused, 8), nowrap('周敏 %s 批准' % d['approve'], 12, T['ink3']))
    bn = banner('warning', '绑定回复已暂停，等你确认',
                '提交审批后客户又来信 %d 封（%s），发送前校验未通过（R-AP-06）。审批单已执行，出库单已创建，外部动作不撤回。' % (len(mails), mail['at']))
    steps = col(exec_step('ok', '报备快递费用 $8.40 已登记', '%s 报备已批准 · 金额已在提交时计入台账 · %s' % (d['approve'], a['aftersales'])) +
                exec_step('ok', '易仓创建售后出库单：易仓 US · 整机黑色 ×1', '%s 积加回传：已推送易仓且未缺货' % d['outbound']) +
                exec_step('todo', '发出英语绑定回复', '%s 已暂停 · 等你选择' % d['paused']), 8)
    qbox = lambda t, body: '<div style="display: flex; flex-direction: column; gap: 4px; min-width: 0px; background: %s; border: 1px solid %s; border-radius: 6px; padding: 8px 12px;">%s%s</div>' % (
        T['subtle'], T['line'], nowrap(t, 12, T['ink3'], 600), body)
    cmp_ = grid(qbox('提交后的新来信 · %s %s' % (mail['from'], mail['at']), text(mail['en'], 13) + row(ai_badge('译文', 11) + nowrap(mail['zh'], 12, T['ink3']), 6)) +
                qbox('待发的绑定回复 · English', text(DRAFTS['marcus_bound'], 13)), 2, 10)
    opt = lambda k, v: '<div style="font-size: 12px; color: %s; line-height: 1.5;"><b style="color: %s;">%s</b>　%s</div>' % (T['ink3'], T['ink2'], k, v)
    opts = col(opt('照常发送', '回复立即发出，工单按原规则转等客户或等内部。') +
               opt('放弃并改写', '回复作废，工单回到待审草稿（转人工工单保持转人工）；改写后不再审批，发送前照常过回复检查；原来信与新来信的 SLA 在改写后的回复发出时结束。'), 2)
    foot = P.draft_like_foot(btn('照常发送', 'primary', 'md', 'send') + btn('放弃并改写', 'secondary', 'md', 'edit'),
                             nowrap('选择后离开「暂停待确认」，结果写入执行日志', 12, T['ink3']))
    c2 = card(head + P.ap_meta(a) + bn + steps + cmp_ + opts + foot, pad='12px 18px', gap=10, tone='warning')
    # ③ 审批人视角：卡片写明暂停与发起人的选择
    chosen = '<div style="display: flex; align-items: center; gap: 8px; background: %s; border: 1px solid %s; border-radius: 6px; padding: 7px 12px; font-size: 12px; color: %s;">%s<span><b style="color: %s;">%s 暂停待确认</b>（提交后客户又来信 %d 封）→ 李婷 %s 选择<b style="color: %s;">「%s」</b>，绑定回复已发出，工单按原规则转等客户或等内部。</span></div>' % (
        T['subtle'], T['line'], T['ink2'], icon('history', 14, T['ink3'], 2), T['ink'], d['paused'], len(mails), d['chosen'], T['ink'], d['choice'])
    c3 = card(between(row(icon('chev_r', 14, T['ink4'], 2) + nowrap(no, 14, T['ink'], 700) + ch, 8), row(state('已执行') + nowrap('周敏 %s 批准' % d['approve'], 12, T['ink3']), 8)) + chosen,
              pad='10px 18px', gap=8)
    frame = mini(col(capf('敏', 'accent', '① 周敏 · 客服主管 · %s · 待我审批' % d['view1']) + c1 +
                     capf('婷', 'green', '② 李婷 · 坐席（发起人）· %s · 我发起的' % d['view']) + c2 +
                     capf('敏', 'accent', '③ 周敏 · 已处理 · %s 之后' % d['chosen']) + c3, 10), VW, 1040, pad='20px')
    frame = col(frame + a11_failed(), 0)
    return variant('A11 绑定回复暂停待确认（新增）', '① 提交后客户又来信时，审批卡头显示非阻断提示「提交后客户又来信 N 封」（信息色），可展开查看原文与 ✦ 中文译文，不影响批准。② 「暂停待确认」是审批单「已执行」之后、绑定回复发出之前的子状态：绑定回复发送前校验不通过（提交后客户又来信，或出现新风险信号）时进入，已执行的外部动作不撤回；发起人在「我发起的」看到卡片标「已执行 · 暂停待确认」，对照新来信与待发回复二选一——「照常发送」：回复发出，工单按原规则转等客户或等内部；「放弃并改写」：绑定回复作废，工单回到待审草稿（转人工工单保持转人工），改写后的回复不再审批、发送前照常过回复检查，原来信与新来信的 SLA 在改写后的回复发出时结束。③ 审批人的卡片写明暂停与发起人的选择（6.3、R-AP-06、D-23）。'
                   '下方为补充小样（v2.54，D-44）：绑定回复发送失败、自动重试 3 次用尽，与客户又来信同一出口——进暂停待确认，卡片只换原因一句、不出新来信对照，站内通知发起人；「照常发送」即立即再发一次。',
                   frame, VW, trigger='AP-20260911-002 提交（09:35）后，Marcus Lee %s 又来信（演示时刻之后，P15 的 10:20 画面里没有）；周敏 %s 打开看到提示，%s 批准，%s 易仓出库单创建成功（积加回传已推送易仓且未缺货），发送绑定回复前校验暂停；李婷 %s 选择「%s」。' % (
                       mail['at'], d['view1'], d['approve'], d['outbound'], d['chosen'], d['choice']))


def a11_failed():
    """A11 补充小样（v2.54，D-44 ④；规格 5.1 N-M5）：绑定回复发送失败、按 E-04 自动重试 3 次用尽，出口与「客户又来信」相同——
    审批单进暂停待确认（原因：发送失败），站内通知发起人。卡片与 ② 相同，只换原因一句；没有新来信，不出对照，只列待发的绑定回复；按钮不变。"""
    no = 'AP-20260911-002'
    a, d, f = P.AP[no], A11_DEMO, A11_FAIL_DEMO
    ch, sm = P.AP_SUMMARY[no]
    paused = chip('暂停待确认', 'warning', 11, dot=True)
    retries = '、'.join(f['retries'])
    head = between(row(nowrap(no, 14, T['ink'], 700) + ch + state('已执行') + paused, 8), nowrap('周敏 %s 批准' % d['approve'], 12, T['ink3']))
    bn = banner('warning', '绑定回复已暂停，等你确认',
                '绑定回复发送失败：%s 首次发送 %s，%s 自动重试均失败。审批单已执行，出库单已创建，外部动作不撤回。' % (f['first'], f['err'], retries))
    steps = col(exec_step('ok', '报备快递费用 $8.40 已登记', '%s 报备已批准 · 金额已在提交时计入台账 · %s' % (d['approve'], a['aftersales'])) +
                exec_step('ok', '易仓创建售后出库单：易仓 US · 整机黑色 ×1', '%s 积加回传：已推送易仓且未缺货' % d['outbound']) +
                exec_step('fail', '发出英语绑定回复', '%s 发送失败 · 已暂停，等你选择' % f['paused']), 8)
    reply = '<div style="display: flex; flex-direction: column; gap: 4px; min-width: 0px; background: %s; border: 1px solid %s; border-radius: 6px; padding: 8px 12px;">%s%s</div>' % (
        T['subtle'], T['line'], nowrap('待发的绑定回复 · English', 12, T['ink3'], 600), text(DRAFTS['marcus_bound'], 13))
    opt = lambda k, v: '<div style="font-size: 12px; color: %s; line-height: 1.5;"><b style="color: %s;">%s</b>　%s</div>' % (T['ink3'], T['ink2'], k, v)
    opts = col(opt('照常发送', '立即再发一次，发出后工单按原规则转等客户或等内部；再失败照样自动重试，用尽后回到这里。') +
               opt('放弃并改写', '回复作废，工单回到待审草稿（转人工工单保持转人工）；改写后不再审批，发送前照常过回复检查。'), 2)
    foot = P.draft_like_foot(btn('照常发送', 'primary', 'md', 'send') + btn('放弃并改写', 'secondary', 'md', 'edit'),
                             nowrap('选择后离开「暂停待确认」，结果写入执行日志', 12, T['ink3']))
    c = card(head + P.ap_meta(a) + bn + steps + reply + opts + foot, pad='12px 18px', gap=10, tone='warning')
    capf = row(avatar('婷', 'green', 20) + nowrap('李婷 · 坐席（发起人）· %s · 我发起的' % f['view'], 12, T['ink3'], 600), 6)
    note = row(icon('info', 13, T['ink4']) + text('李婷 %s 收到站内通知「绑定回复暂停待确认」，点开到这张卡。工单保持待审批，SLA 照常计时。' % f['paused'], 12, T['ink3']), 6, 'flex-start')
    return cap('A11 补充小样（v2.54）· 绑定回复发送失败：%s 首次发送失败，%s 自动重试均失败（E-04），与客户又来信同一出口——暂停待确认，只换原因一句' % (f['first'], retries)) + \
        mini(col(capf + c + note, 10), VW, 600, pad='20px')


# ---------------------------------------------------------------- 补充小样（探路票 14，D-34）
def cap(t):
    """补充小样的小标题（与 StatesAfterSales 同写法）。"""
    return '<div style="display: flex; align-items: center; gap: 6px; padding: 14px 0px 8px 0px; font-size: 11px; font-weight: 700; letter-spacing: 0.06em; color: %s;"><div style="width: 6px; height: 6px; border-radius: 999px; background: %s;"></div>%s</div>' % (
        T['ink3'], T['ink4'], t)


def a7_more():
    """A7 补充小样（票 08-3）：原审批人周敏在「待我审批」看到「回填差异待确认」，计入审批角标；认可后清单转已回填，
    不认可须写原因，清单退回发起人、回到待操作重新回填。"""
    reason_ = '卖家中心只允许退商品金额 MX$800.00，运费 MX$89.00 需另走「运费退款」，已提交申请。'
    head = between(row(nowrap('AP-20260911-001', 14, T['ink'], 700) + cat('人工操作清单') + state('差异待确认'), 8), nowrap('陈晨 11:20 回填 · 等你确认', 12, T['ink3']))
    nums = grid(stat('审批金额', 'MX$889.00') + stat('回填金额', 'MX$800.00', tone='warning') + stat('差额', '−MX$89.00', tone='warning') +
                stat('外部单号', '302-8811234-9901122-R1'), 4, 12)
    why = '<div style="font-size: 12px; color: %s; line-height: 1.55; border-left: 2px solid %s; padding-left: 10px;"><b style="color: %s;">差异说明 · 陈晨</b>　%s</div>' % (
        T['ink2'], T['warn_line'], T['ink'], reason_)
    foot = P.draft_like_foot(btn('认可差异', 'primary', 'md', 'check') + btn('不认可', 'secondary', 'md', 'x'),
                             nowrap('认可后清单转「已回填」，动作记为成功，西班牙语回复发出', 12, T['ink3']))
    c = card(head + row(nowrap('Mateo Rivas', 12, T['ink2']) + channel('亚马逊', 'MX', 'Forcome Direct') + nowrap('亚马逊退款 · 截图 1 张', 12, T['ink3']), 8) + nums + why + foot,
             pad='14px 18px', gap=11, tone='warning')
    tabs_html = tabs([('待我审批', 1), ('我发起的', None), ('人工操作清单', 0), ('已处理', None)], '待我审批')
    body = field('不认可的原因', textarea_box(None, '写清楚哪里不对、要发起人怎么改', 'error', 64, '0 / 200'), True, error='请填写不认可的原因') + \
        muted('提交后清单退回陈晨，回到「待操作」重新回填；陈晨收到通知（站内 + 钉钉工作通知）。', 12)
    dlg = dialog('不认可回填差异？', body, btn('取消', 'secondary', st='focus') + btn('退回重新回填', 'danger', 'md', 'chev_l'), 460, None,
                 'AP-20260911-001 · 回填 MX$800.00 / 审批 MX$889.00')
    top = mini(col(row(avatar('敏', 'accent', 20) + nowrap('周敏 · 客服主管（原审批人）· 11:22', 12, T['ink3'], 600), 6) + tabs_html + c, 10), VW, 372, pad='20px')
    return cap('A7 补充小样 · 原审批人确认回填差异：「待我审批」里以「回填差异待确认」出现，计入审批角标（周敏 1）') + top + \
        cap('点「不认可」：原因必填，为空时报错；默认焦点在「取消」') + '<div style="display: flex; justify-content: center; padding: 10px 0px 20px 0px;">%s</div>' % dlg


def a9_scope():
    """A9 补充小样（D-29 ②）：店铺数据范围内除发起人外无人可审，转备用审批人（备用审批人不受店铺范围限制）。"""
    a = dict(P.AP['AP-20260911-001'], by='周敏')
    top = '<div style="display: flex; align-items: center; gap: 8px; background: %s; border: 1px solid %s; border-radius: 6px; padding: 7px 12px; font-size: 12px; color: %s;">%s<span><b style="color: %s;">备用审批人：王磊</b>　店铺 Forcome Direct 的数据范围内除发起人周敏外没有能审批报备的人，系统已转给你（R-AP-02）。</span></div>' % (
        T['accent_bg'], T['accent_line'], T['ink2'], icon('user', 14, T['accent'], 2), T['accent_ink'])
    c = P.ap_card_collapsed(a, cat('报备 · 额外赔偿') + cat('动作 · SP-API'), '报备额外赔偿 MX$889.00（与退款为同一笔）+ SP-API 亚马逊退款。', None, None, '剩 3h 10m', banner=top)
    return cap('A9 补充小样 · 店铺范围内无人可审（D-29 ②）：示例假设另一位客服主管赵倩的店铺范围不含 Forcome Direct；备用审批人不受店铺范围限制') + \
        mini(c, VW, 196, pad='20px')


# ---------------------------------------------------------------- A12 已处理 · 按「一步确认」筛选（17-10，v2.48，D-39）
# 演示时刻之后（09-13）：周敏事后抽检 09-12 的一步确认单（data.ONE_STEP_DONE）；抽检量同 R-SD-03
def os_diff():
    import states_inbox_ai as SIA
    return SIA.addr_cmp(ONE_STEP['diff'])


def a12():
    D = ONE_STEP_DAY
    tabs_html = tabs([('待我审批', 4), ('我发起的', None), ('人工操作清单', 0), ('已处理', None)], '已处理')
    head = '<div style="background: #ffffff; padding: 14px 20px 0px 20px; border-bottom: 1px solid %s; display: flex; flex-direction: column; gap: 6px;">%s%s</div>' % (
        T['line'], between(text('审批', 18, T['ink'], 700), row(avatar('敏', 'accent', 20) + nowrap('周敏 · 客服主管', 12, T['ink3']), 6)),
        '<div style="margin-bottom: -1px;">%s</div>' % tabs_html.replace('border-bottom: 1px solid %s;">' % T['line'], 'border-bottom: 0px;">', 1))
    flt = between(row(nowrap('确认方式', 12, T['ink3']) + seg(['全部', '主管审批', '一步确认'], '一步确认', 'sm') + filter_chip('日期', D['day']) + filter_chip('店铺', '全部'), 8),
                  row(nowrap('%s 一步确认 %d 单 · 已执行 %d · 抽检 %d 单 · 已抽 %d / %d' % (D['day'], D['count'], D['exec'], D['sample'], D['done'], D['sample']), 12, T['ink3']), 6))
    rows = []
    for no, cu, what, by, at, res, ex, smp, why in ONE_STEP_DONE:
        rs = state(res) if res != '已撤销' else chip('已撤销', 'muted', 11, dot=True)
        # 抽检列：待抽检 / 合格，下一行写挑中原因（v2.49）；待执行期间撤销的未执行，不抽检
        if smp in ('todo', 'ok'):
            sc = col(row({'todo': chip('待抽检', 'warning', 11), 'ok': chip('合格 · 周敏', 'success', 11, 'check')}[smp], 0) + nowrap(why, 11, T['ink3']), 2)
        else:
            sc = nowrap('未执行 · 不抽检' if smp == 'skip' else '未抽中', 11, T['ink4'])
        rows.append([nowrap(no, 13, T['accent'], 600), col(text(cu, 13, T['ink'], 600) + ellipsis(what, 12, T['ink3']), 1),
                     chip('一步确认 · %s' % by, 'accent', 11), nowrap(at, 12, T['ink2']), col(row(rs, 0) + ellipsis(ex, 11, T['ink3']), 2), sc])
    tbl = mtable([('审批单', 'left'), ('客户与内容', 'left'), ('确认方式', 'left'), ('确认', 'left'), ('结果', 'left'), ('抽检', 'left')], rows,
                 '128px minmax(0, 1fr) 112px 48px 168px 104px', py=8, bars={0: 'accent'})
    sm = card(between(row(nowrap(ONE_STEP['no'], 13, T['ink'], 700) + chip('一步确认 · %s' % ONE_STEP['by'], 'accent', 11) + chip('待抽检', 'warning', 11) + nowrap('随机', 11, T['ink3']), 8),
                      nowrap('%s %s 确认 · %s 经 Shopify Admin API 执行成功 · 回复已发出' % (ONE_STEP['by'], ONE_STEP['confirm_at'], ONE_STEP['exec_at']), 12, T['ink3'])) +
              row(nowrap('Shopify %s 改收货地址' % ONE_STEP['order'], 12, T['ink2'], 600) + os_diff(), 16) +
              row(chip('积加发货状态：未发货', 'success', 11, 'check_c') + chip('同一国家 · 地址校验通过', 'success', 11, 'check_c') +
                  nowrap('金额：不涉及金额（订单 %s）' % ONE_STEP['order_amount'], 12, T['ink2']) +
                  nowrap('所在格：修改订单 × 改地址 × 不涉及金额', 12, T['ink3']), 8, wrap=True, extra='row-gap: 4px;') +
              col(row(nowrap('已发出的回复', 12, T['ink3'], 600) + nowrap('经 support@forcome.com · %s · 结论性回复' % ONE_STEP['exec_at'], 11, T['ink4']) + ai_badge('A 版 · 未修改', 10), 6) +
                  ellipsis(ONE_STEP['en'].replace('\n\n', ' ').replace('\n', ' '), 12, T['ink2']), 3) +
              between(muted('需更正：工单转人工（抽检需更正），指派给%s，✦ 起草更正回复；要补救的动作另起审批单，走主管审批。随机抽中的计入这一格的熔断统计。' % ONE_STEP['by'], 12),
                      row(btn('需更正', 'secondary', 'sm', 'x') + btn('合格', 'secondary', 'sm', 'check'), 6)),
              pad='10px 14px', gap=8, tone='accent')
    frame = mini(head + '<div style="padding: 14px 20px; display: flex; flex-direction: column; gap: 10px;">%s%s%s</div>' % (flt, tbl, sm), VW, 820)
    return variant('A12 已处理 · 一步确认与事后抽检（v2.48，D-39）',
                   '「待我审批」只剩主管审批档；一步确认的单不进「待我审批」，执行后进「已处理」，标「一步确认 · 确认人」（确认人记为审批人，R-AP-02 的例外）。'
                   '「已处理」筛选行加「确认方式：全部 · 主管审批 · 一步确认」，作为事后抽检入口：客服主管次日抽检前一天已执行的一步确认单，抽检量同 R-SD-03（min(当日单数, max(10%, 5 单))）；'
                   '挑法同 R-SD-03（v2.49）：一半随机，另一半依次按客户再次来信、金额从高到低补满，抽检列下一行写挑中原因。待执行期间撤销的单记「已撤销」，没有执行结果可查，写「未执行 · 不抽检」（确认人撤销的计入这一格的撤销率）。'
                   '点开看执行所需的事实（原新地址、积加发货状态、金额、所在格）与执行结果（执行时刻、已发出的回复），标「合格」或「需更正」：需更正时工单转人工（原因「抽检需更正」），指派给原确认人，✦ 按抽检说明起草更正回复，由坐席审后发出；要补救的动作另起审批单，一律走主管审批。'
                   '只有随机抽中的计入这一格的抽检需更正率。',
                   frame, VW, trigger='演示时刻之后（09-13 09:40，09:30 抽检已挑好）：客服主管周敏在 P15「已处理」选「一步确认」，抽检 09-12 的一步确认单（修改订单 × 改地址 × 不涉及金额 09-11 已升档）。')


def build():
    vs = [a1(), a2(), a3(), a4(), a5(), a6(), a7(), a8(), a9(), a10(), a11(), a12()]
    rows_ = ''
    for k in range(0, len(vs), 2):
        rows_ += grid(''.join(vs[k:k + 2]), template='%dpx %dpx' % (VW, VW), gap=32, extra='align-items: start;')
    leg = row(state('待审批') + state('执行中') + chip('暂停待确认', 'warning', 11, dot=True) + state('已执行') + state('执行失败') + state('已驳回') + state('已撤回') + state('待执行') + state('待操作') + state('已回填') + sla('剩 3h 10m', 'normal') + sla('剩 48m', 'warning') + sla('已超时 20m', 'danger'), 6)
    return board('审批状态', 'P15 审批页的空、批准确认、驳回、超时、执行失败、人工操作清单回填、坐席撤回、备用审批人、剩 1 小时提醒与处理锁、绑定回复暂停待确认（A1–A11），已处理里的一步确认与事后抽检（A12，v2.48）。审批单把动作、报备、绑定回复合成一张。演示时刻 %s（A4、A5、A10、A11 为当天稍后的画面）。' % NOW_LABEL,
                 col(rows_, 36), 1920, 800, leg)


if __name__ == '__main__':
    save('StatesApproval.dc.html', build())
    print('ok')
