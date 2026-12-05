# -*- coding: utf-8 -*-
"""StatesInbox.dc.html —— 收件箱与工单状态 I1–I24（I16–I18 为第一期开发记录，见 PRD 17.6；I19 已删去（D-36）；I20、I21 为人工提交审批与转售后确认，底图为完整版收件箱（D-37）；I22–I24 为完整版补齐（D-31）；
I25–I33 为 AI 部分的补齐（票 20，D-37），v2.47 拆到 StatesInboxAI（build_states_inbox_ai.py，D-38）；I25 的画面函数仍在本文件，I26–I33 在 states_inbox_ai.py）。"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui import *
from data import *  # 含 P1_FACTORY_MAIL（I18 生产厂来信正文）、P2_*（I19–I21 第二阶段演示）
from inbox_parts import *
from common import mtable, cbox, table_empty, scaled
from as_common import sec_head, toggle_off_disabled
from build_states_as import option_list  # 筛选芯片的下拉列表（I22 调整优先级、I23 关闭原因）
import build_inbox
import build_tickets
from build_tickets import unassigned_head, unassigned_note, i17_table
import build_ledger as BL  # 只复用右侧抽屉 drawer / drawer_over 与 fold_line、lbl_note

VW = 880  # 变体画面宽度（两列）


def abs_(inner, css):
    return '<div style="position: absolute; %s">%s</div>' % (css, inner)


def scrim_frame(bg_html, dlg, w=VW, h=550):
    return '<div style="width: %dpx; height: %dpx; position: relative; overflow: hidden; background: %s;">%s<div style="position: absolute; inset: 0px; background: rgba(16,24,40,0.45); display: flex; align-items: center; justify-content: center;">%s</div></div>' % (
        w, h, T['canvas'], bg_html, dlg)


# ---------------------------------------------------------------- I1 收件箱加载中
def i1():
    q = ('<div style="width: 308px; flex-shrink: 0; background: #ffffff; border: 1px solid %s; border-radius: 16px; overflow: hidden; display: flex; flex-direction: column;">'
         '<div style="padding: 14px 16px 12px 16px; border-bottom: 1px solid %s; display: flex; flex-direction: column; gap: 10px;">%s%s</div>%s</div>') % (
        T['line'], T['line'], between(text('待处理', 16, T['ink'], 700), skel('84px', 20, 999)), skel('100%', 42, 6), skel_rows(8))
    mid = '<div style="flex: 1; min-width: 0px; display: flex; flex-direction: column; background: #ffffff; border: 1px solid %s; border-radius: 16px; overflow: hidden;"><div style="background: #ffffff; border-bottom: 1px solid %s; padding: 14px 20px; display: flex; flex-direction: column; gap: 10px;">%s%s%s</div><div style="padding: 14px 20px; display: flex; flex-direction: column; gap: 12px;">%s%s%s</div></div>' % (
        T['line'], T['line2'], skel('46%', 16), skel('72%', 10), skel('38%', 10), skel('100%', 56, 8), skel('100%', 92, 8),
        card(col(row(spinner(16) + muted('正在载入 AI 草稿…', 12), 8) + skel('60%', 12) + skel('100%', 10) + skel('94%', 10) + skel('88%', 10) + skel('100%', 10) + skel('52%', 10), 10), pad='14px 16px', tone='accent'))
    right = '<div style="width: 332px; flex-shrink: 0; background: #ffffff; border: 1px solid %s; border-radius: 16px; padding: 16px 18px; display: flex; flex-direction: column; gap: 14px;">%s</div>' % (
        T['line'], ''.join(col(skel('30%', 10) + skel('100%', 12) + skel('80%', 12) + skel('90%', 12), 8) + divider() for _ in range(3)))
    page = app('liting', '收件箱', ['收件箱', '待处理'], three_col(q, mid, right))
    return variant('I1 收件箱加载中', '保留外壳、导航与队列标题，三栏用骨架占位；草稿区显示行内转圈。超过 10 秒转为加载失败（设计规范第 9 节：原因 + 重试）。',
                   build_inbox_scaled(page), VW, trigger='首屏数据超过 300ms 未返回。')


def build_inbox_scaled(page, s=0.6111):
    from common import scaled
    return scaled(page, 1440, 900, s)


# ---------------------------------------------------------------- I2 队列为空
def i2():
    counts = {'需处理': 0, '待审草稿': 0, '转人工': 1, '待审批': 3, '等待中': 6, '全部': 10}  # 4 张都处理后：Mateo 已发进展回复、审批单仍在审，仍是转人工（prd_c I2）
    em = empty('check_c', '需处理已清空', '没有待审草稿，也没有未回复的转人工工单。新来信生成草稿或触发转人工后会自动出现在这里。',
               row(btn('查看全部 10 张', 'secondary', 'sm') + btn('看待审批 3 张', 'ghost', 'sm'), 6), compact=True)
    qc = queue_column(None, '需处理', '<div style="padding-top: 60px;">%s</div>' % em, counts)
    mid = '<div style="flex: 1; display: flex; align-items: center; justify-content: center;">%s</div>' % empty('inbox', '未选择工单', '从左侧队列选择一张工单开始处理。', compact=True)
    frame = mini('<div style="flex: 1; display: flex; min-height: 0px;">%s%s</div>' % (qc, mid), VW, 440)
    return variant('I2 队列为空', '默认分段「需处理」（待审草稿 + 转人工）计数为 0 时列表区显示空状态，给出跳到其他分段的出口；中栏显示未选择。计数随处理实时更新（4 张处理后：待审批 +1、等待中 +3）。',
                   frame, VW, trigger='默认分段「需处理」没有工单（本例：3 张草稿与 1 张转人工都已处理）。')


# ---------------------------------------------------------------- I3 草稿生成中（流式输出，票 20 D-37）
def i3_stream():
    d = SARAH_D_STREAM
    tabs_html = ver_tabs(SARAH_VERSIONS + [('D', row(spinner(14) + 'D 生成中', 6), '')], 'D',
                         huan(d['ask'], disabled='第 D 版生成中，完成或停止后才能再换一版'), keys=False)
    caret = '<span style="display: inline-block; width: 2px; height: 15px; background: %s; vertical-align: -2px; margin-left: 1px;"></span>' % T['accent']
    txt = ''.join('<div>%s</div>' % p_ for p_ in d['done']) + '<div>%s%s</div>' % (d['typing'], caret)
    body = body_box(txt, 'readonly', gap=5, hint='生成中只读')
    wait = row(icon('info', 13, T['ink4']) + nowrap('依据芯片与回复检查在生成完成后出现；检查完成前不能提交', 12, T['ink3']), 6)
    head = row(chip('生成中', 'accent', 11) + btn('停止', 'secondary', 'sm', 'x'), 8)
    foot = act_foot(btn('提交审批', 'primary', 'md', icon_right='arrow_r', disabled=True, reason='第 D 版生成中，回复检查完成前不能提交'),
                    right=nowrap('可点版本页签切回 A / B / C 版', 12, T['ink3']), note=None)
    dc = draft_card('本来信第 4 版 · 最多 5 版 · 按你的要求「%s」' % d['ask'], tabs_html, '', body, wait, '', '', foot, head_right=head)
    return mini(dc, VW, 330, pad='20px')


def i3_fail():
    tabs_html = ver_tabs(SARAH_VERSIONS, 'A', huan(SARAH_D_STREAM['ask']))
    bad = ('<div style="display: flex; align-items: center; gap: 8px; background: %s; border: 1px solid %s; border-radius: 8px; padding: 4px 6px 4px 10px;">%s'
           '<div style="flex: 1; min-width: 0px; font-size: 12px; color: %s;"><b style="color: %s;">AI 暂时没有生成出来</b>（30 秒未返回）· 原来的 A、B、C 版都在，可以照常提交或手写</div>%s</div>') % (
        T['warn_bg'], T['warn_line'], icon('alert', 14, T['warn'], 2), T['ink2'], T['warn'], btn('重试', 'secondary', 'sm', 'refresh'))
    dc = draft_card(SARAH_AI['meta'], tabs_html, '', sarah_body(compact=True), '', check_row(), '', act_foot(btn('提交审批', 'primary', 'md', icon_right='arrow_r')), top=bad)
    return mini(dc, VW, 392, pad='20px')


def i3_stopped():
    tabs_html = ver_tabs(SARAH_VERSIONS, 'A', huan(SARAH_D_STREAM['ask']))
    ts = toast('neutral', '已停止，第 D 版没有保留', '回到 A 版；指令还在输入框里，可以改了再换一版')
    return '<div style="width: %dpx; height: 160px; position: relative; background: %s;"><div style="padding: 16px 20px;">%s</div><div style="position: absolute; right: 20px; bottom: 12px;">%s</div></div>' % (
        VW, T['canvas'], card(tabs_html, pad='10px 14px'), ts)


def i3():
    frame = stack(('① 流式生成中：正文逐段出现，只读；顶部「生成中 · 停止」', i3_stream()),
                  ('② 点「停止」：丢弃本次结果，换一版回到原草稿（让 AI 起草则回到空白）', i3_stopped()),
                  ('③ 生成失败或超时：草稿区就地提示，原草稿保留，工单状态不变', i3_fail()))
    return variant('I3 草稿生成中', '「换一版」「让 AI 起草」流式输出：新版本页签转圈并自动选中，正文逐段出现、生成中只读，卡头「生成中」带「停止」；依据芯片与回复检查在生成完成后出现，检查完成前「提交审批」「发送」不可点。'
                   '「换一版」一般 15 秒内出完、「让 AI 起草」20 秒内（P95），界面一档时限 30 / 45 秒。②「停止」丢弃本次结果。③失败或超时只在草稿区提示「AI 暂时没有生成出来」带「重试」，不改工单状态、不标「AI 未处理」，回复框照常可手写。',
                   frame, VW, trigger='坐席点「换一版」（本例带指令「语气再软一点，别写具体到货日期」，10:21）；首次生成在后台进行，队列行写「分诊中」（I4 ①）。')


# ---------------------------------------------------------------- I4 AI 未处理
CN_OFF_WHY = '模型服务暂不可用，不能自动翻译；请直接用客户语言写，恢复后可切回中文写'


def cn_off(t='用中文写'):
    """模型不可用时「用中文写」开关置灰（R-LG-03；spec：模型不可用时改用客户语言直接写），外层 title 悬停说明原因。"""
    return '<div title="%s" style="display: inline-flex; flex-shrink: 0; white-space: nowrap; cursor: not-allowed;">%s</div>' % (CN_OFF_WHY, toggle_off_disabled(t))


def no_zh_col(at):
    """模型不可用时并排的译文栏：「暂无译文」+ 原因 + 重试，不阻塞处理（spec「译文与摘要」，票 12 #14）。"""
    return '<div style="border-left: 1px solid %s; padding-left: 14px; display: flex; flex-direction: column; align-items: flex-start; gap: 6px;">%s%s%s</div>' % (
        T['line'], row(icon('translate', 14, T['ink4']) + nowrap('暂无译文', 12, T['ink2'], 600), 5),
        muted('%s 翻译时模型服务超时，不影响回复与处理。' % at, 12), btn('重试', 'secondary', 'sm', 'refresh'))


def i4_extra():
    """补充小样（票 12 #14）：同一时刻的来信卡与回复框——暂无译文可重试；「用中文写」置灰（悬停说明），直接用英语写。"""
    two = grid('<div>%s</div>' % MSG_IN['sarah_en'] + no_zh_col('16:00'), gap=14, template='minmax(0, 1.2fr) minmax(0, 1fr)')
    msg = customer_msg('Sarah Mitchell', '亚马逊买家消息 · 09-10 16:00', two, '', seg(['并排', '原文', '译文'], '并排', 'sm'))
    why = '亚马逊站内信不支持图片和链接'
    tb = row(nowrap('回复语言', 12, T['ink3']) + select_box('English', width='104px', h=28) + cn_off() + divider(True, 16) +
             btn('插入图片', 'secondary', 'sm', 'image', disabled=True, reason=why) + btn('插入链接', 'secondary', 'sm', 'link', disabled=True, reason=why), 8)
    tip = '<div style="padding-left: 168px;">%s</div>' % tooltip(CN_OFF_WHY)
    reply = card(tb + tip + textarea_box("Hi Sarah,<br><br>I'm sorry the tracking has been stuck since Sep 5. I'm checking with UPS now", st='focus', h=96, counter='96 / 2000'),
                 pad='12px 16px', gap=8)
    return mini(col(msg + reply, 12), VW, 400, pad='20px')


def i4():
    t = TK['T-20260910-0192']
    t4 = dict(t, status='转人工')
    row_html = queue_row(t4, True, sla('23h 40m', 'normal'), status_html=row(esc_state() + chip('AI 未处理', 'warning', 11, 'alert'), 4))
    t5 = dict(TK['T-20260910-0195'], status='分诊中')
    tri = queue_row(t5, False, sla('23h 55m', 'normal'), status_html=row(spinner(12) + nowrap('分诊中 · 16:25 重试', 11, T['ink3']), 4))
    left = '<div style="width: 308px; flex-shrink: 0; background: #ffffff; border-right: 1px solid %s; padding: 6px 8px; box-sizing: border-box; display: flex; flex-direction: column; gap: 3px;">%s%s</div>' % (
        T['line'], row_html, tri)
    bn = banner('warning', 'AI 暂不可用 · 新来信先排队重试，仍不成功的转人工；恢复后自动补出草稿',
                '这封 09-10 16:00 来信起草 4 次都没有成功（16:02 超时；16:03 重试主模型、改用备用 gemini-3.5-flash 也失败；16:07、16:17 主备都不可用），16:17 起记为转人工。风险关键词已在收信时拦截，未命中。你没开始手写时，恢复后系统自动补出草稿。')
    why = '亚马逊站内信不支持图片和链接'
    reply = card(row(nowrap('回复语言', 12, T['ink3']) + select_box('English', width='104px', h=28) + cn_off() + divider(True, 16) +
                     btn('插入图片', 'secondary', 'sm', 'image', disabled=True, reason=why) + btn('插入链接', 'secondary', 'sm', 'link', disabled=True, reason=why), 8) +
                 textarea_box("Hi Sarah,<br><br>I'm sorry the tracking has been stuck since Sep 5. I'm checking with UPS now", st='focus', h=110, counter='96 / 2000') +
                 checkbox('我确认这封回复没有超出政策（模型不可用，只跑了规则项；记入审计）', True) +
                 draft_foot(btn('发送', 'primary', 'md', 'send') + btn('提交审批', 'secondary', 'md') +
                            btn('让 AI 起草', 'secondary', 'md', 'spark', disabled=True, reason='AI 暂不可用，恢复后可用'), nowrap('规则项照常检查；不勾选时「发送」不可点', 12, T['ink3'])),
                 pad='12px 16px', gap=10)
    right = '<div style="flex: 1; min-width: 0px; padding: 16px 20px; display: flex; flex-direction: column; gap: 12px;">%s%s</div>' % (bn, reply)
    a = mini('<div style="flex: 1; display: flex; min-height: 0px;">%s%s</div>' % (left, right), VW, 400)
    frame = stack(('① 16:20 的画面：Sarah Mitchell 的来信重试用尽记为转人工；Marcus Lee 的新来信还在排队重试（分诊中）', a),
                  ('② 补充小样：同一时刻的来信卡与回复框——暂无译文，可重试；「用中文写」置灰，直接用英语写', i4_extra()))
    return variant('I4 AI 未处理', '后台起草失败先排队重试（1 分钟后重试主模型，仍失败这一封改用备用 gemini-3.5-flash；主模型熔断打开时直接用备用；主备都不可用再 5、15 分钟），期间工单保持「分诊中」；用尽或 SLA 剩余不足 2 小时才记「转人工」并带「AI 未处理」标记（E-03）。'
                   '横幅只在主备都不可用连续超过 10 分钟时出现；回复框直接可写，「让 AI 起草」置灰直到恢复；模型项检查不可用，「不越政策」由坐席勾选确认。界面上「换一版」「让 AI 起草」的失败不走这里，见 I3 ③。'
                   '② 模型不可用时来信卡的译文位置写「暂无译文」与原因，带「重试」，不影响回复与处理；回复框「用中文写」开关置灰，悬停说明原因，直接用客户语言写，模型恢复后可切回中文写。',
                   frame, VW, trigger='后台模型不可用（E-03）。本例为 Sarah 来信（09-10 16:00）后起草一直超时、16:20 的画面。')


# ---------------------------------------------------------------- I5 发送失败
def send_status(kind, title, sub):
    """草稿卡底栏的发送状态（行内，不弹浮层）：bad 发送失败（E-04）· warn 进了待发队列（E-02）· unknown 发送结果不明（E-35，v2.53）。"""
    bg, bd, fg, ic = {'bad': (T['bad_bg'], T['bad_line'], T['bad'], 'alert'), 'warn': (T['warn_bg'], T['warn_line'], T['warn'], 'clock'),
                      'unknown': (T['warn_bg'], T['warn_line'], T['warn'], 'alert')}[kind]
    return ('<div style="display: flex; align-items: center; gap: 8px; background: %s; border: 1px solid %s; border-radius: 8px; padding: 6px 10px;">%s'
            '<div style="display: flex; flex-direction: column; gap: 1px; min-width: 0px;"><div style="font-size: 12px; font-weight: 600; color: %s; white-space: nowrap;">%s</div>'
            '<div style="font-size: 11px; color: %s; white-space: nowrap;">%s</div></div></div>') % (bg, bd, icon(ic, 15, fg, 2), fg, title, T['ink3'], sub)


def i5_queued():
    """补充小样（票 12 #7，E-02）：店铺邮箱连接中断时，邮件回复进待发队列，恢复后按提交顺序发出。演示时刻之后的画面（P02 的 10:20 没有中断）。"""
    q = QUEUED_SEND_DEMO
    tabs_html = ver_tabs([(k, n, ai_badge('推荐', 11) if k == 'A' else '') for k, n in OLIVIA_VERSIONS], 'A', '')
    why = '%s 连接中断（%s 起），邮箱恢复后按提交顺序自动发出' % (q['mailbox'], q['since'])
    foot = draft_foot(btn('邮箱恢复后自动发出', 'primary', 'md', 'clock', disabled=True, reason=why) + btn('复制草稿', 'ghost', 'md', 'copy'),
                      send_status('warn', '%s 已进待发队列：%s 连接中断 · 草稿已保留' % (q['at'], q['mailbox']),
                                  '恢复后按提交顺序自动发出，本封排第 %d · 工单仍为「待审草稿」，SLA 继续计时' % q['pos']))
    dc = draft_card('A 版 · 以 %s 发出' % q['mailbox'], tabs_html, '', build_inbox.olivia_body(), '', check_row(), '', foot)
    note = row(icon('info', 13, T['ink4']) + nowrap('全站顶部同时显示 G4 红色横幅「%s」。' % G4_BANNER[0], 12, T['ink3']), 6)
    return mini(col(dc + note, 10), VW, 560, pad='20px')


def i5_exhausted():
    """补充小样（票 12 #7，E-04）：3 次自动重试（1、5、15 分钟后）都失败，底栏改为手动重试，并站内通知发送人（G10 补充小样）。"""
    tabs_html = ver_tabs(SARAH_VERSIONS, 'B', '')
    foot = draft_foot(btn('立即重试', 'primary', 'md', 'send') + btn('复制草稿', 'ghost', 'md', 'copy'),
                      send_status('bad', '%s 发送失败：3 次自动重试均失败 · 草稿已保留' % SEND_EXHAUSTED_AT,
                                  '10:22、10:27、10:42 各重试一次 · 已站内通知发送人 · SLA 继续计时'))
    dc = draft_card('B 版无审批项 · 可直接发送', tabs_html, '', body_box(paras(DRAFTS['sarah_B']), hint=EDIT_HINT), '', check_row(), '', foot)
    return mini(dc, VW, 338, pad='20px')


def i5_unknown():
    """补充小样（E-35，v2.53，D-43）：发出时接口超时，按邮件编号在「已发送」里没查到——可能已经发出、系统无法确认，不自动重发；
    发送人二选一：「已发出」按回复已发出处理，「重新发送」先二次确认（客户可能收到两封）。"""
    u = SEND_UNKNOWN_DEMO
    tabs_html = ver_tabs(SARAH_VERSIONS, 'B', '')
    foot = draft_foot(btn('已发出', 'secondary', 'md', 'check') + btn('重新发送', 'secondary', 'md', 'send') + btn('复制草稿', 'ghost', 'md', 'copy'),
                      send_status('unknown', '%s 发送结果不明：可能已经发出，系统无法确认' % u['at'],
                                  'Gmail 接口超时 · %s 在「已发送」里没有查到这封 · 不会自动重发 · 已站内通知发送人' % u['checked']))
    dc = draft_card('B 版无审批项 · 可直接发送', tabs_html, '', body_box(paras(DRAFTS['sarah_B'])), '', check_row(), '', foot)
    note = row(icon('info', 13, T['ink4']) + text('请到 %s 的「已发送」按收件人与时间核对。「已发出」：按回复已发出处理，结束 SLA，工单转等客户；「重新发送」用新的邮件编号再发一次。'
                                                 '选之前工单保持「待审草稿」，SLA 继续计时。' % u['mailbox'], 12, T['ink3']), 6, 'flex-start')
    body = muted('这封回复可能已经发出。重新发送后，Sarah Mitchell 可能收到两封内容相同的邮件；原来那封如果其实已经发出，不会撤回。'
                 '建议先到 %s 的「已发送」里按收件人与时间核对。' % u['mailbox'], 13)
    dlg = dialog('重新发送这封回复？', body, btn('取消', 'secondary', st='focus') + btn('重新发送', 'primary', 'md', 'send'), 460, 'warning',
                 'Sarah Mitchell · B 版 · %s 第一次发送，结果不明' % u['at'])
    top = mini(col(dc + note, 10), VW, 384, pad='20px')
    return top + cap('点「重新发送」：二次确认写明客户可能收到两封；默认焦点在「取消」') + \
        '<div style="display: flex; justify-content: center; padding: 20px 0px; background: %s;">%s</div>' % (T['canvas'], dlg)


def i5_held():
    """补充小样（6.1 补充说明 8，v2.53，D-43）：坐席点了发送、真正发出前客户又来信——回复不发出，写明没发出与原因；
    正文保留，可一键填回回复框；工单已按新来信回到分诊中重新处理，发送人收到站内通知。"""
    h = HELD_SEND_DEMO
    head = between(row(icon('alert', 16, T['warn'], 2) + text('你 %s 发送的回复没有发出' % h['sent_at'], 14, T['ink'], 700) + chip('未发出 · 客户又来信', 'warning', 11), 8),
                   nowrap('B 版 · %s %s 点发送' % (h['by'], h['sent_at']), 12, T['ink3']))
    why = text('Sarah Mitchell %s 又来了一封信。系统在发出前核对到新来信，这封回复没有发出。工单已回到「分诊中」，AI 正在按新来信重新起草；你写的正文保留在这里。' % h['new_at'], 13, T['ink2'])
    foot = draft_foot(btn('填回回复框', 'primary', 'md', 'edit') + btn('查看新来信', 'secondary', 'md', 'inbox') + btn('复制', 'ghost', 'md', 'copy'),
                      nowrap('填回后照常编辑、检查再发送；不需要时不用处理', 12, T['ink3']))
    held = card(head + why + body_box(paras(DRAFTS['sarah_B']), st='readonly') + foot, pad='14px 16px', gap=10, tone='warning')
    new_mail = card(row(icon('message', 14, T['ink3']) + nowrap('新来信 · Sarah Mitchell · %s' % h['new_at'], 12, T['ink2'], 600), 6) +
                    text('“%s”' % h['new_mail'], 13, T['ink']), pad='10px 14px', gap=6)
    drafting = card(row(spinner(16) + muted('正在按 %s 的新来信起草…' % h['new_at'], 12), 8), pad='10px 14px')
    note = row(icon('info', 13, T['ink4']) + nowrap('发送人同时收到站内通知「回复未发出 · 客户又来信」，点开回到这张工单。', 12, T['ink3']), 6)
    return mini(col(new_mail + held + drafting + note, 10), VW, 512, pad='20px')


def i5():
    tabs_html = ver_tabs(SARAH_VERSIONS, 'B', '')
    body = body_box(paras(DRAFTS['sarah_B']), hint=EDIT_HINT)
    status = send_status('bad', '10:21 发送失败：Gmail 返回错误（503）· 草稿已保留', '第 1 / 3 次自动重试 · 工单仍为「待审草稿」，SLA 继续计时')
    foot = draft_foot(btn('48 秒后自动重试', 'primary', 'md', 'refresh', disabled=True, reason='正在倒计时，48 秒后自动重试；想马上发送请点「立即重试」') +
                      btn('立即重试', 'secondary', 'md', 'send') + btn('复制草稿', 'ghost', 'md', 'copy'), status)
    dc = draft_card('B 版无审批项 · 可直接发送', tabs_html, '', body, '', check_row(), '', foot)
    note = row(icon('info', 13, T['ink4']) + nowrap('停留在本页时只在底栏行内提示，不弹右上浮层；离开页面时才弹浮层（不自动消失，带「立即重试」与「回到工单」）。', 12, T['ink3']), 6)
    a = mini(col(dc + note, 10), VW, 380, pad='20px')
    frame = stack(('① 10:21 Sarah Mitchell 的 B 版发送失败，第 1 次自动重试倒计时', a),
                  ('② 补充小样 · %s：店铺邮箱连接中断（E-02）——Olivia Turner 的 A 版进待发队列' % QUEUED_SEND_DEMO['at'], i5_queued()),
                  ('③ 补充小样 · %s（接 ①）：3 次自动重试均失败（E-04）——改为手动重试，站内通知发送人' % SEND_EXHAUSTED_AT, i5_exhausted()),
                  ('④ 补充小样（v2.53）· %s 发送结果不明（E-35）：接口超时，「已发送」里没有查到——不自动重发，由发送人选「已发出」或「重新发送」' % SEND_UNKNOWN_DEMO['at'], i5_unknown()),
                  ('⑤ 补充小样（v2.53）· %s 未发出 · 客户又来信：重试前核对到 %s 的新来信，回复不发出，正文可填回回复框' % (HELD_SEND_DEMO['sent_at'], HELD_SEND_DEMO['new_at']), i5_held()))
    return variant('I5 发送失败', '失败状态只在底栏行内显示：原因 + 自动重试倒计时（1、5、15 分钟后，最多 3 次）+ 立即重试 + 复制草稿；草稿原样保留。坐席离开本页后才弹右上浮层。'
                   '② 店铺邮箱连接中断时（E-02），邮件回复进待发队列：底栏写「已进待发队列」、中断的邮箱与排队位置，邮箱恢复后按提交顺序自动发出；主按钮置灰并悬停说明，全站同时显示 G4 横幅。'
                   '③ 3 次自动重试都失败：底栏写「3 次自动重试均失败」与重试时刻，主按钮改为「立即重试」，站内通知发送人（G10 补充小样）。三种情况工单都保持原状态，SLA 继续计时。'
                   '④ 发送结果不明（v2.53，E-35）：接口超时或连接在提交后断开，系统先在「已发送」里按邮件编号查，没查到时不自动重发；底栏写「发送结果不明」与已查过「已发送」，'
                   '按钮「已发出」（按回复已发出处理）与「重新发送」（二次确认写明客户可能收到两封，换新的邮件编号），站内通知发送人（自动发送的通知工单负责人，没有负责人通知客服主管）；选之前工单保持原状态，SLA 继续计时。'
                   '⑤ 未发出 · 客户又来信（v2.53，6.1 补充说明 8）：坐席点了发送、真正发出前（含重试与待发队列）客户又来信，回复不发出；卡片写明没发出与原因，正文保留，'
                   '「填回回复框」一键填回、「查看新来信」定位到那封来信；工单已按新来信回到分诊中重新处理；站内通知发送人。',
                   frame, VW, trigger='点「发送」后邮箱服务商返回错误（E-04）、接口超时或连接在提交后断开（E-35），或店铺邮箱连接中断（E-02）；真正发出前客户又来信（6.1 补充说明 8）。')


# ---------------------------------------------------------------- I6 他人处理中
def i6():
    bn = banner('info', '陈晨正在处理这张工单', '10:12 开始编辑回复。你可以查看会话和上下文，回复框只读；5 分钟无操作后自动释放。',
                row(btn('申请接手', 'secondary', 'sm', 'handoff') + btn('刷新', 'ghost', 'sm', 'refresh'), 6))
    tabs_html = ver_tabs(SARAH_VERSIONS, 'A', '')
    body = body_box(paras(DRAFTS['sarah_A']), 'readonly', hint='只读 · 陈晨编辑中，点击正文不会进入编辑')
    why = '陈晨正在处理这张工单（编辑锁），申请接手或等 5 分钟无操作自动释放后可用'
    foot = draft_foot(btn('提交审批', 'primary', 'md', icon_right='arrow_r', disabled=True, reason=why) + btn('转人工', 'secondary', 'md', 'handoff', disabled=True, reason=why),
                      row(avatar('晨', 'green', 20) + nowrap('陈晨 编辑中', 12, T['ink2']) + icon('lock', 14, T['ink4']), 6))
    dc = draft_card('09-10 16:01 生成', tabs_html, '', body, '', '', '', foot, head_right=chip('只读', 'muted', 11, 'lock'))
    a = mini(col(bn + dc, 12), VW, 450, pad='20px')
    # 补充小样（票 12 #16）：客服主管周敏看到的横幅，按钮为「强制接手」（不再有「申请接手」）；被接手的一方见 G7 补充小样
    lead = banner('info', '陈晨正在处理这张工单', '10:12 开始编辑回复。你可以查看会话和上下文，回复框只读；5 分钟无操作后自动释放。',
                  row(btn('强制接手', 'secondary', 'sm', 'lock') + btn('刷新', 'ghost', 'sm', 'refresh'), 6))
    lead_note = row(icon('info', 13, T['ink4']) + nowrap('强制接手后回复框转为周敏可编辑，陈晨那边转只读并看到 G7 横幅；强制接手记入审计。', 12, T['ink3']), 6)
    b = mini(col(lead + lead_note, 10), VW, 150, pad='20px')
    frame = stack(('① 坐席打开陈晨正在编辑的工单', a), ('② 补充小样：客服主管周敏看到的横幅——按钮为「强制接手」', b))
    return variant('I6 他人处理中', '蓝色横幅写明谁、从何时开始处理；草稿正文只读（浅底，点击不进入编辑），所有写操作置灰并悬停说明原因。'
                   '② 客服主管看到的按钮为「强制接手」（「更多」菜单里同一项，I22），点后立即接手、记入审计；被接手的一方回复框转只读，见 G7。',
                   frame, VW, trigger='另一名坐席已开始编辑回复（编辑锁，R-TK-06）。')


# ---------------------------------------------------------------- I7 草稿失效
def i7():
    bn = banner('warning', '编辑期间客户又来了一封信，原草稿已失效', '10:18 Sarah Mitchell 又发来 1 封，系统已为新来信重新生成草稿（10:19）。你在旧稿里改过 1 处，已保存在草稿历史，可一键合并到新稿。')
    newmsg = '<div style="border: 1px solid %s; border-radius: 8px; background: %s; padding: 8px 14px; display: flex; flex-direction: column; gap: 2px;">%s%s</div>' % (
        T['accent_line'], T['accent_bg'], row(chip('新来信', 'accent', 10) + text('Sarah Mitchell', 13, T['ink'], 700) + muted('亚马逊买家消息 · 10:18', 12), 8),
        text(MSG_IN['sarah_followup'], 13, T['ink']))
    # 坐席在旧稿里加的一句、旧稿与新稿正文：data.DRAFTS
    mine = DRAFTS['sarah_edit']
    add = lambda s: '<span style="background: %s; box-shadow: inset 0 -1.5px 0 %s; padding: 0px 1px;">%s</span>' % (T['ok_bg'], T['ok_solid'], s)
    old = body_box('<div>%s %s</div>' % (DRAFTS['sarah_A_stale'], add(mine)), 'stale', pad='8px 12px')
    new = body_box('<div>%s %s</div>' % (DRAFTS['sarah_new'], add(mine)), pad='8px 12px')
    lbl = lambda a, b: row(nowrap(a, 12, T['ink2'], 600) + b, 6)
    legend = row('<span style="display: inline-block; width: 14px; height: 9px; background: %s; box-shadow: inset 0 -1.5px 0 %s;"></span>' % (T['ok_bg'], T['ok_solid']) + nowrap('你的修改（合并后保留）', 11, T['ink3']), 5)
    newtabs = ver_tabs([('A', 'A 今天补发', ai_badge('推荐', 11)), ('B', 'B 先查件', ''), ('C', 'C 部分退款', '')], 'A', '', keys=False)
    cmp_ = grid(col(lbl('旧草稿 · A 先补发', state('已失效')) + old, 6) + col(lbl('新草稿 · 合并预览', ai_badge('10:19 生成 · 依据 新来信 + 原 3 条', 11)) + newtabs + new, 6), 2, 12)
    foot = draft_foot(btn('把我的修改合并到新稿', 'primary', 'md', 'merge') + btn('只用新稿', 'secondary', 'md') +
                      btn('提交审批', 'secondary', 'md', icon_right='arrow_r', disabled=True, reason='旧草稿已失效；请先选择合并或只用新稿，新稿会重新运行回复检查'), legend)
    a = mini(col(bn + newmsg + card(cmp_ + foot, pad='12px 14px', gap=10), 10), VW, 470, pad='20px')
    risk = banner('danger', '新来信命中风险信号：平台风险 · A-to-Z · 已转人工', '10:18 原文「I\'ll open an <b>A-to-Z claim</b> if…」· 关键词规则 · 原草稿已失效；已按新来信预先起草参考草稿（风险工单 · 仅供参考，I29 ②）',
                  link('查看参考草稿', 12, 'chev_r'))
    b_ = mini(col(risk + row(state('转人工') + nowrap('旧草稿标「已失效」留在草稿历史；你在旧稿里改的那一句可在参考草稿里「合并我的修改」', 12, T['ink3']), 8), 10), VW, 150, pad='20px')
    frame = stack(('① 新来信没有命中风险：新稿按 3 版重新生成，合并预览', a), ('② 新来信命中风险信号：工单转人工，原草稿失效', b_))
    return variant('I7 草稿失效', '黄色横幅 + 新消息高亮（强调底）；旧草稿标「已失效」、正文置灰；新稿按新来信重新判意图、重新生成（照 R-DF-01 出 1–3 版），并排对照，你的修改用绿色底线标出，点「把我的修改合并到新稿」保留这些改动，合并后重新运行回复检查。'
                   '② 新来信命中风险信号时工单转人工，横幅写命中原文，按信号决定是否预先起草参考草稿。',
                   frame, VW, trigger='坐席编辑或审阅期间客户来了新信。')


# ---------------------------------------------------------------- I8 提交审批确认
def i8():
    def line(k, v):
        return '<div style="display: flex; gap: 12px; align-items: flex-start; padding: 8px 0px; border-bottom: 1px solid %s;"><div style="width: 64px; flex-shrink: 0; font-size: 12px; color: %s; padding-top: 1px;">%s</div><div style="flex: 1; min-width: 0px; font-size: 13px; color: %s; line-height: 1.55;">%s</div></div>' % (
            T['line2'], T['ink3'], k, T['ink'], v)
    body = col(line('动作', '易仓创建售后出库单：易仓 US · V2 黑色 ×1 · UPS Next Day Air') +
               line('报备', '快递费用 <b>%s</b>' % money(ORDERS['113-4567890-1234567']['resend_freight'])) +
               line('绑定回复', 'English · A 先补发，积加回传已推送易仓且未缺货后自动发出') +
               line('售后单', '同时创建：寄配件 · 易仓有货 · 物流问题（FSH 100%，向 UPS 索赔）') +
               line('审批人', row(nowrap('客服主管 周敏 · 时限 4 小时（14:20 前）', 13, T['ink']) + late_chip(SARAH_PROGRESS['sla_due'], SARAH_PROGRESS['late_why']), 6, wrap=True)) +
               line('进展回复', '同时发出（I20 里已勾选）· ✦ 按模板「%s」起草，不含承诺；确认后与审批一起提交，发出后结束这封来信的 SLA 计时' % SARAH_PROGRESS['template']), 0)
    dlg = dialog('提交审批？', body, btn('取消', 'secondary') + btn('提交审批', 'primary', icon_right='arrow_r'), 520, None, '提交后工单转「待审批」（转人工工单保持「转人工」）。审批通过前，绑定回复不会发出。')
    return variant('I8 提交审批确认（人工提交）', '只用于 I20 人工提交审批面板：弹窗逐项列出动作、报备、绑定回复（积加回传已推送易仓且未缺货后自动发出）、同时创建的售后单、审批人与时限；'
                   'SLA 剩余短于「审批剩余时限 + 所含动作的预计执行时长」时，审批人一行标「赶不上 SLA」并写出 SLA 截止，I20 里勾选了「同时发出进展回复」的列出这一项，确认后与审批一起提交（R-SL-05，v2.47 D-38）。'
                   '确认后浮层「已提交审批 · 周敏 14:20 前处理」，说明「撤销窗口结束后才建审批单与售后单、通知周敏；撤销不留痕迹」，带 5 秒「撤销」（6.3，v2.50）；人工提交的一律走主管审批（R-AP-09 ⑧）。'
                   'AI 草稿带出的审批项不弹本窗，点「提交审批」直接提交并给 5 秒撤销（I27，v2.46 D-37）。',
                   col(scrim_frame(build_inbox_scaled(build_inbox.p01()), dlg) +
                       mini('<div style="display: flex; justify-content: flex-end;">%s</div>' % toast('success', '已提交审批 · 周敏 14:20 前处理', '撤销窗口结束后才建审批单与售后单、通知周敏；撤销不留痕迹', undo=5, remain=4), VW, 124, pad='16px 20px'), 0),
                   VW, trigger='在 I20 人工提交审批面板填好后点「提交审批」；下方为确认后的浮层。')


# ---------------------------------------------------------------- I9 SLA 已超时
def i9():
    t = TK['T-20260902-0071']
    rows = queue_row(t, True, sla('已超时 2h 00m', 'danger'), 'danger') + queue_row(TK['T-20260910-0176'], False, sla('已超时 1h 27m', 'danger'))
    left = '<div style="width: 308px; flex-shrink: 0; background: #ffffff; border-right: 1px solid %s;">%s</div>' % (T['line'], rows)
    head = conv_head(dict(t, sla_left='已超时 2h 00m'), '晨', tags=[], actions=icon_btn('more', 'secondary', 28), sla_label='SLA')
    bn = banner('danger', 'SLA 已超时 2 小时', '亚马逊来信 09-10 11:15 到达，24 小时内未回复，已计入平台考核。请尽快回复；工单负责人陈晨与客服主管周敏已收到通知。',
                btn('插入进展回复模板', 'secondary', 'sm', 'book'))
    right = '<div style="flex: 1; min-width: 0px; display: flex; flex-direction: column;">%s<div style="padding: 14px 20px;">%s</div></div>' % (head, bn)
    frame = mini('<div style="flex: 1; display: flex; min-height: 0px;">%s%s</div>' % (left, right), VW, 300)
    return variant('I9 SLA 已超时', '队列行 SLA 胶囊改为红色「已超时 N 小时」，并保留红色左条；详情顶部红色横幅。Shopify 与邮件的内部目标超时同样显示，但不计入平台考核。',
                   frame, VW, trigger='来信超过 24 小时未回复（本例为 09-11 13:15 的画面）。')


# ---------------------------------------------------------------- I10 搜索无结果
def i10():
    filt = row(filter_chip('状态', '转人工', True) + filter_chip('渠道') + filter_chip('店铺', 'forcome.mx', True) + filter_chip('来源') + filter_chip('意图') + filter_chip('情绪') + btn('清除筛选', 'link', 'sm'), 6)
    cols = [('', 'left'), ('工单号', 'left'), ('主题', 'left'), ('渠道与店铺', 'left'), ('客户', 'left'), ('状态', 'left'), ('SLA 剩余', 'left')]
    em = empty('search', '没有符合条件的工单', '当前筛选：状态 转人工 · 店铺 forcome.mx。换个条件，或清除筛选后查看全部 13 张。', btn('清除筛选', 'secondary', 'md', 'x'))
    tbl = table_empty(cols, '16px 116px minmax(0, 1fr) 170px 100px 72px 90px', em)
    frame = mini(col(filt + tbl, 10), VW, 380, pad='20px')
    return variant('I10 搜索无结果', '保留筛选条与表头，表体换成空状态，写明当前条件并给出清除筛选。筛选条件保留在地址栏。',
                   frame, VW, trigger='工单列表筛选或搜索结果为空。')


# ---------------------------------------------------------------- I11 合并工单
def i11():
    cur = '<div style="background: %s; border: 1px solid %s; border-radius: 6px; padding: 8px 12px; display: flex; flex-direction: column; gap: 3px;">%s%s</div>' % (
        T['subtle'], T['line'], row(muted('当前工单', 12) + nowrap(MERGE_DEMO['no'], 12, T['ink'], 700) + state('分诊中'), 8), text('%s · %s · 无订单号' % (MERGE_DEMO['subject'], MERGE_DEMO['at']), 13, T['ink2']))
    main_t = next(t for t in TICKETS if t['no'] == 'T-20260902-0071')
    opts = radio_card('%s · %s' % (main_t['no'], main_t['subject']),'%s · %s · 订单 %s · 最近来信 %s' % (main_t['status'], main_t['owner'], main_t['order'], main_t['last_in']), True, None)
    body = cur + label('合并到') + opts + \
        muted('只列出同店铺（Forcome Direct）、同客户（Mateo Rivas）的未关闭工单。合并后当前工单变为「已合并」只读，消息与标签并入主工单。', 12)
    dlg = dialog('合并工单', body, btn('取消', 'secondary') + btn('合并到 T-20260902-0071', 'primary', 'md', 'merge'), 520)
    bg = build_inbox_scaled(build_inbox.p03())
    return variant('I11 合并工单', '选择主工单（单选）；候选只来自同店铺、同客户的未关闭工单；不同店铺的工单不出现。成功后跳转主工单并浮层提示。'
                   '下方为补充小样（v2.54，D-44）：有未结束审批单（待审批、待执行、执行中，或绑定回复暂停待确认）的工单只能作主工单、不能被并入，「更多」菜单的「合并」置灰，悬停写原因与可行的做法；两张都有时不能合并。'
                   '合并时被并工单排队中的自动发送取消、待审草稿失效，售后单改挂主工单，未回复的客户来信在主工单按客户又来信处理（R-TK-04）。',
                   col(scrim_frame(bg, dlg) + i11_blocked(), 0), VW, trigger='演示时刻之后到达的新来信 %s（%s，Mateo Rivas 另开的一封）：打开它点「更多 → 合并」。背景为 P03 画面（%s，此时尚无其他未关闭工单），仅示意。' % (MERGE_DEMO['no'], MERGE_DEMO['at'], NOW[-5:]))


def i11_blocked():
    """I11 补充小样（v2.54，D-44 ①；R-TK-04 合并时在途的对象）：有未结束审批单的工单只能作主工单、不能被并入；两张都有时不能合并。
    「合并」在「更多」菜单里置灰，悬停写原因，与「没有可合并的工单」同一写法（AC-TK-10）。"""
    m = MERGE_BLOCK_DEMO
    t = TK[m['ticket']]
    why = '这张工单有未结束的审批单 %s（%s），不能并入其他工单。可以打开 %s，把它并入这张' % (m['approval'], m['approval_state'], m['other'])
    both = '这张工单与 %s 都有未结束的审批单，不能合并。等其中一张的审批单结束后再合并' % m['other']
    head = conv_head(t, '婷', actions=btn('内部备注', 'secondary', 'sm', 'message') + icon_btn('more', 'secondary', 28, active=True))
    menu = col(sub('坐席（李婷）') + more_menu('坐席', {'合并': why}), 6)
    tips = col(sub('「合并」置灰 · 悬停说明') + tooltip(why) + sub('两张都有未结束的审批单时') + tooltip(both), 8, 'flex: 1; min-width: 0px;')
    body = '<div style="padding: 14px 20px; display: flex; gap: 24px; align-items: flex-start;">%s%s</div>' % (menu, tips)
    return cap('补充小样（v2.54）· 合并置灰 · 有未结束审批单：Marcus Lee %s 另开会话来信建了 %s；在 %s（%s %s）点「更多」' % (
        m['at'], m['other'], m['ticket'], m['approval'], m['approval_state'])) + mini(head_strip(head) + body, VW, 350, T['subtle'])


# ---------------------------------------------------------------- I12 合并客户身份
def i12():
    def basis(t, ok):
        return row(icon('check_c' if ok else 'x_c', 14, T['ok_solid'] if ok else T['ink4'], 2) + nowrap(t, 12, T['ink'] if ok else T['ink3']), 5)
    cand = '<div style="border: 1.5px solid %s; background: %s; border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px;">%s%s%s</div>' % (
        T['accent'], T['accent_bg'], between(row(text('Sarah Mitchell', 13, T['ink'], 700) + channel('邮件', None, 'forcome.com'), 8), chip('匹配 2 / 3', 'accent', 10)),
        muted('s.mitchell.home@example.com · 来信 1 封（08-22），无订单', 12),
        row(basis('同名', True) + basis('同收货地址（来信中提供）', True) + basis('同邮箱', False), 14))
    body = input_box('Sarah Mitchell', 'focus', icon_name='search') + label('候选客户 · 1 个') + cand + \
        banner('info', '合并后两个身份的工单与订单显示在同一档案', '对客户的回复仍从来信的店铺身份发出，不提及其他店铺的订单。合并记入审计，可拆分。')
    dlg = dialog('合并客户身份', body, btn('取消', 'secondary') + btn('确认合并', 'primary', 'md', 'merge'), 520, None, '把其他身份合并到 Sarah Mitchell（亚马逊 US · Forcome Direct）。')
    bg = build_inbox_scaled(build_tickets.p06())
    return variant('I12 合并客户身份', '搜索候选客户，逐项显示匹配依据（同名、同地址、同邮箱）；人工确认后合并，身份管理里可拆分（二次确认）。',
                   scrim_frame(bg, dlg), VW, trigger='客户档案点「合并身份」。')


# ---------------------------------------------------------------- I13 链接或图片不合规
def i13():
    pop = '<div style="width: 460px; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 8px; box-shadow: %s; padding: 14px 16px; display: flex; flex-direction: column; gap: 12px;">%s%s%s%s</div>' % (
        T['line'], SHADOW_MD, text('插入链接', 13, T['ink'], 700),
        field('网址', input_box('https://bit.ly/v2-filter', st='error'), True, error='链接不在白名单：bit.ly。请从素材库选择或联系客服主管加白'),
        field('显示文字', input_box('V2 filter care guide')),
        row(spacer() + btn('取消', 'secondary', 'sm') + btn('插入', 'primary', 'sm', disabled=True, reason='链接不在白名单，改用素材库或白名单内的链接后可插入'), 8))
    a = col(label('邮件渠道 · 非白名单链接') + row(btn('插入图片', 'secondary', 'sm', 'image') + btn('插入链接', 'accent_outline', 'sm', 'link') + btn('素材库', 'secondary', 'sm', 'book'), 8) + pop, 10)
    tip = '<div style="position: relative; padding-top: 6px;">%s</div>' % tooltip('亚马逊站内信不支持图片和链接。草稿里的图示步骤已改写为文字步骤。')
    why = '亚马逊站内信不支持图片和链接'
    b = col(label('亚马逊渠道 · 插入按钮置灰') + row(btn('插入图片', 'secondary', 'sm', 'image', disabled=True, reason=why) + btn('插入链接', 'secondary', 'sm', 'link', disabled=True, reason=why), 8) + tip +
            '<div style="margin-top: 6px;">%s</div>' % banner('danger', '回复检查未通过：渠道内容能力', '正文含链接 forcome.com/support。站内信不能带链接，请删除后重新检查。', None) +
            row(btn('提交审批', 'primary', 'md', icon_right='arrow_r', disabled=True, reason='回复检查未通过：正文含链接，删除后重新检查才能提交') + muted('检查通过前不可提交', 12), 8), 10)
    frame = mini('<div style="flex: 1; display: flex; gap: 24px;"><div style="flex: 1; min-width: 0px;">%s</div><div style="width: 1px; background: %s;"></div><div style="width: 330px; flex-shrink: 0;">%s</div></div>' % (a, T['line'], b), VW, 400, pad='20px')
    return variant('I13 链接或图片不合规', '邮件：输入框即时校验白名单，报错写明域名与出路，「插入」禁用。亚马逊：插入按钮置灰，悬停说明原因；正文若仍含链接，回复检查判不通过并禁用提交。',
                   frame, VW, trigger='邮件草稿插入非白名单链接或非素材库图片；亚马逊草稿尝试插入。')


# ---------------------------------------------------------------- I14 未归属店铺队列
def i14():
    def rec(store, basis):
        return '<div style="display: flex; align-items: flex-start; gap: 5px; font-size: 12px; color: %s; line-height: 1.5;"><span style="color: %s; font-weight: 700;">✦</span><div>推荐 <b style="color: %s;">%s</b><span style="color: %s;">（依据：%s）</span></div></div>' % (
            T['ink2'], T['accent'], T['ink'], store, T['ink4'], basis)

    def pick(v):
        return row(select_box('✦ ' + v, width='186px', h=28) + btn('确认', 'primary', 'sm'), 6)
    cols = [('来信', 'left'), ('识别依据 · AI 推荐', 'left'), ('到达 · SLA', 'left'), ('指定店铺（已预选推荐，主管确认）', 'left')]
    # 来信、识别依据与推荐店铺：data.UNASSIGNED_MAIL
    rows = [
        [col(text(m['customer'], 13, T['ink'], 600) + ellipsis(m['subject'], 12, T['ink3']), 1),
         col(text(m['source'], 12, T['warn'], 600) +
             rec(m['store'], '%s · %s 生成' % (m['basis'], m['at'])), 3),
         col(nowrap(m['at'], 12, T['ink2']) + sla(m['sla'], 'normal'), 3), pick(m['store'])]
        for m in UNASSIGNED_MAIL
    ]
    tbl = mtable(cols, rows, 'minmax(0, 1fr) minmax(0, 1.8fr) 100px 250px', py=10)
    head = unassigned_head(len(UNASSIGNED_MAIL))
    note = banner('warning', '%d 封来信识别不出店铺，未生成草稿' % len(UNASSIGNED_MAIL), 'SLA 按原到达时间照常计时。AI 推荐只做预选，主管点「确认」后才归入该店铺队列并开始五步处理（E-13）。')
    tail = row(icon('check_c', 14, T['ok_solid'], 2) + nowrap('确认后本行移出，浮层「已归入 forcome.mx · 5 秒后归并并生成草稿」可撤销；改选其他店铺同样生效，记入推荐采纳统计。', 12, T['ink3']), 6)
    frame = mini(col(head + note + tbl + tail, 12), VW, 420, pad='20px')
    return variant('I14 未归属店铺队列', '客服主管周敏的视角（仅客服主管可见，不受店铺数据范围限制；P04 筛选「未归属店铺 2」或收件箱提醒进入）。提示「2 封来信识别不出店铺，未生成草稿 · SLA 按原到达时间照常计时」；每行显示识别依据（收件地址、卖家 ID）与 ✦ AI 推荐店铺（写依据与生成时间），下拉已预选推荐值，主管确认后生效；确认前不生成草稿、不能回复。不设登记入口：管理员登记新店铺后，收件地址匹配的来信会自动归位。',
                   frame, VW, trigger='收件地址或卖家 ID 未登记（E-13、AC-TK-09、AC-TK-11）。')


# ---------------------------------------------------------------- I15 已达 5 版上限
def i15():
    vers = SARAH_VERSIONS + [('D', 'D 先退运费', ''), ('E', 'E 延期说明', '')]
    huan = '<div style="position: relative;">%s<div style="position: absolute; right: 0px; top: 34px; z-index: 2; width: 250px; display: flex; justify-content: flex-end;">%s</div></div>' % (
        btn('换一版', 'ghost', 'sm', 'refresh', disabled=True, reason='本封来信已生成 5 版，达到上限'), tooltip('本封来信已生成 5 版，达到上限。请修改现有版本或手写回复。'))
    tabs_html = ver_tabs(vers, 'A', huan)
    foot = act_foot(btn('提交审批', 'primary', 'md', icon_right='arrow_r'), note=None)
    dc = draft_card('本来信已生成 5 版 · 已达上限', tabs_html, draft_toolbar('English', False, media=False, hint='亚马逊站内信不支持图片和链接'), sarah_body(), '', '', '', foot, gap=8)
    frame = mini(dc, VW, 470, pad='20px')
    return variant('I15 已达 5 版上限', '同一来信最多 5 版（R-DF-01）。第 5 版生成后「换一版」置灰，悬停提示原因；其余操作不受影响，可点正文修改、提交或拒绝后手写。',
                   frame, VW, trigger='同一封来信已有 A–E 共 5 版草稿（AC-AI-05）。')


# ---------------------------------------------------------------- 第一阶段（I16–I18）共用：一个变体里上下放两张画面，各带一行小标题
def cap(t):
    return '<div style="padding: 8px 14px; background: %s; border-bottom: 1px solid %s; font-size: 12px; font-weight: 600; color: %s;">%s</div>' % (
        T['subtle'], T['line'], T['ink2'], t)


def stack(*parts):
    """parts: [(小标题, 画面 html)]，自上而下排列。"""
    out = ''.join('<div style="display: flex; flex-direction: column;%s">%s%s</div>' % (' border-top: 1px solid %s;' % T['line'] if i else '', cap(c), h)
                  for i, (c, h) in enumerate(parts))
    return '<div style="width: %dpx; display: flex; flex-direction: column; background: %s;">%s</div>' % (VW, T['canvas'], out)


# ---------------------------------------------------------------- I16 第一阶段工单列表
def i16():
    main = build_inbox_scaled(build_tickets.p04_p1())
    drill = scaled(build_tickets.p04_p1(True, 520), 1440, 520, 0.6111)
    frame = stack(('① 第一阶段 P04 · 周敏（客服主管）· 共 16 条', main), ('② 从 P17「每日工单量」09-10 的柱下钻进入（局部画面：示例数据只含其中 7 张）', drill))
    return variant('I16 第一阶段工单列表',
                   '按 P04「第一阶段」小节：只读，没有指标行、快捷视图、批量条、选择框、优先级、意图、情绪、负责人、导出、新建工单。筛选 状态 · 渠道 · 店铺 · 站点 · 来源 · 最近来信（近 30 天），条件写在地址栏；右侧「未归属店铺 2」只对客服主管显示，打开 I17。'
                   '列 工单号 · 主题 · 来源（非客户显示徽标）· 渠道与店铺（含站点）· 客户 · 订单号 · 状态 · SLA 剩余 · 最近来信（当天只写时分）。SLA：待回复写最早一封未回复的应回复来信的剩余或「已超时」，Shopify 与邮件加「· 内部」，来源为生产厂的工单写「—」；等客户「已回复」；已解决、已关闭「—」。'
                   '默认排序：已超时在前，其后按剩余升序，再按 待回复 → 等客户 → 已解决 → 已关闭，组内按最近来信倒序；表头「SLA 剩余」（默认 ↑，再点 ↓）与「最近来信」（灰色 ↕，点后 ↓ 最新在前、再点 ↑）可排序，排序也写在地址栏。点击行进 I18。'
                   '② 下钻进入时筛选行多一枚可移除的「来自报表：%s ×」芯片（只写条件），下方计数行写「共 %d 条」与出处；事件数多于工单数时写「共 N 次新建或重开 · M 张工单」，首响、SLA 按封计时写「共 N 封来信 · M 张工单」（PRD P04「第一阶段」v2.32）。'
                   '列表为空按 I10：说明写当前筛选，条件偏离默认时接「换个条件，或清除筛选后查看全部 N 张。」与「清除筛选」；清除后也一张都没有时只写到「换个条件试试。」、不给「清除筛选」，条件就是默认且为空时只有标题与「当前筛选：…。」（说明写法同 P13，PRD P04「第一阶段」v2.36）。' % (P1_DRILL['label'], P1_DRILL['count']),
                   frame, VW, trigger='第一阶段客服主管打开 P04（默认首页）；或从 P17 下钻进入。')


# ---------------------------------------------------------------- I17 第一阶段未归属店铺来信队列
def i17():
    note = unassigned_note
    mails = UNASSIGNED_MAIL
    tail = row(icon('info', 13, T['ink4']) + nowrap('点「指定」后本行移出；5 秒撤销窗口结束才归并成工单，撤销则来信回到队列、不产生工单。', 12, T['ink3']), 6)
    a = mini(col(unassigned_head(len(mails), False) + note(len(mails)) + i17_table(mails) + tail, 12), VW, 380, pad='20px')
    rest = [m for m in mails if m['store'] != 'forcome.mx']  # Lucía Herrera 已指定到 forcome.mx，移出队列
    ts = '<div style="position: absolute; right: 20px; bottom: 16px;">%s</div>' % toast('success', '已归入 forcome.mx', '5 秒后归并成工单', undo=5, remain=5)
    b = mini(col(unassigned_head(len(rest), False) + note(len(rest)) + i17_table(rest), 12) + ts, VW, 344, pad='20px')
    # 补充小样（待办 15，协调者 2026-10-07 决定）：P04 打开队列的整页、队列为空
    page = build_inbox_scaled(build_tickets.p04_p1(view='unassigned'))
    blank = build_inbox_scaled(build_tickets.p04_p1(view='unassigned_empty'))
    # 补充小样⑤⑥：窗口结束提交「指定」失败（协调者 2026-10-07 决定 Q8）——断网或服务器出错时行回到队列、可重试；别人已先指定或已自动归位时行随刷新移出
    retry = btn('立即重试', 'link', 'sm')
    fail_net = '<div style="position: absolute; right: 20px; top: 16px;">%s</div>' % toast('error', '指定店铺失败：网络不可用', '来信仍在未归属店铺队列里', action=retry)
    c = mini(col(unassigned_head(len(mails), False) + note(len(mails)) + i17_table(mails), 12) + fail_net, VW, 380, pad='20px')
    fail_taken = '<div style="position: absolute; right: 20px; top: 16px;">%s</div>' % toast('error', '指定店铺失败：这封来信已被指定或已自动归位', '已归入 forcome.mx')
    d = mini(col(unassigned_head(len(rest), False) + note(len(rest)) + i17_table(rest), 12) + fail_taken, VW, 344, pad='20px')
    frame = stack(('① 周敏打开 P04「未归属店铺 2」', a), ('② Lucía Herrera 选 forcome.mx 后点「指定」：本行移出，撤销浮层倒计时', b),
                  ('③ 补充小样：P04 打开队列的整页（入口为选中态，列表区换成队列）', page), ('④ 补充小样：队列为空（入口计数 0 用中性色，没有提示条）', blank),
                  ('⑤ 补充小样：窗口结束提交时断网——Lucía Herrera 回到队列，失败浮层可重试', c),
                  ('⑥ 补充小样：提交时别人已先指定（或已自动归位）——这一行随刷新移出，失败浮层写已归入的店铺', d))
    return variant('I17 第一阶段未归属店铺来信队列',
                   '与 I14 同一入口与位置（仅客服主管可见，不受店铺数据范围限制），但没有 ✦ 推荐列：列为 来信（客户 + 主题）· 识别依据（收件地址 To / Delivered-To +「未登记」）· 到达 · SLA · 指定店铺（下拉未预选，只列周敏的授权店铺）+「指定」。'
                   '② 点「指定」后该行移出，浮层「已归入 forcome.mx · 5 秒后归并成工单 · 撤销」带倒计时；窗口结束才提交归并，撤销后来信回到队列、不产生工单。'
                   '③ 入口是切换按钮（地址栏 ?view=unassigned）：打开时为选中态（主色浅底，同「最近来信」芯片），P04 页头不变，筛选行只留右侧入口，列表区换成队列；再点入口回到工单列表；站内通知「未归属店铺来信」点进来直接打开队列。'
                   '④ 队列为空：入口照常显示，计数 0 用中性色；标题计数同为中性色，不显示提示条，表格保留表头、表体为空状态「没有识别不出店铺的来信」（同 I10 的空状态组件，没有按钮）。'
                   '⑤ 窗口结束提交失败（断网或服务器出错，来信仍未指定）：行回到队列，G5 失败浮层「指定店铺失败：<原因>」，说明「来信仍在未归属店铺队列里」，带「立即重试」；'
                   '⑥ 别人已先指定或已自动归位：失败浮层「指定店铺失败：这封来信已被指定或已自动归位」，说明「已归入 <店铺>」，不带重试，这一行随刷新移出。',
                   frame, VW, trigger='第一阶段店铺识别失败（E-13）：收件地址未登记。')


# ---------------------------------------------------------------- I18 第一阶段工单详情
def mail_hdr(t):
    """来信卡正文顶部的邮件头小字（发件人、Auto-Submitted 等识别依据）。"""
    return '<div style="font-size: 11px; color: %s; line-height: 1.5; margin-bottom: 2px; font-variant-numeric: tabular-nums;">%s</div>' % (T['ink4'], t)


def auto_reply_card(a):
    """带 Auto-Submitted 的我方邮件：灰色虚线卡，写「自动回复 · 不算回复」，不结束 SLA 计时（R-SL-08）。数据取 data.P1_AUTO_REPLY。"""
    av = avatar(icon('send', 13, T['ink4'], 2), 'grey', 28)
    head = row(nowrap('我方', 13, T['ink3'], 600) + nowrap('%s · %s' % (a['from'], a['at'][6:]), 12, T['ink4']) + chip('自动回复 · 不算回复', 'muted', 10), 8)
    bubble = '<div style="background: %s; border: 1px dashed %s; border-radius: 4px 12px 12px 12px; padding: 7px 13px 9px 13px; font-size: 13px; line-height: 1.6; color: %s;">%s%s</div>' % (
        T['subtle'], T['line_strong'], T['ink3'], mail_hdr(a['header']), a['body'])
    return '<div style="display: flex; gap: 10px; align-items: flex-start;">%s<div style="flex: 1; min-width: 0px; display: flex; flex-direction: column; gap: 6px;">%s%s</div></div>' % (av, head, bubble)


def i18_kinds():
    """第二张小图：SLA 结果的写法（P1_SLA_KINDS，取自不同工单）· 生产厂来信卡 · 自动回复 · 未回复来信的「标记无需回复」；
    待办 17 补其他供应商来信卡（协调者 2026-10-07 决定 Q6 b）。"""
    slab = card(col(''.join(build_tickets.sla_line(*x) for x in P1_SLA_KINDS), 9), title='SLA 结果 · 写法示例', extra=nowrap('取自不同工单', 11, T['ink3']), pad='12px 16px', gap=10)
    fx = [t for t in P1_EXTRA_TICKETS if t['source'] == '生产厂'][0]
    fav = avatar(icon('factory', 14, T['flow'], 2), 'violet', 28)
    store = [s for s in STORES if s['name'] == fx['store']][0]
    fmail = message(fx['customer'], '邮件 · %s' % fx['last_in'][6:],
                    mail_hdr('发件人 %s → %s' % (fx['from'], store['mailbox'])) + '<b>%s</b><br>%s' % (fx['subject'], P1_FACTORY_MAIL), 'in', fav,
                    build_tickets.source_badge('生产厂', 10) + chip('不计（生产厂）', 'muted', 10) + spacer() + btn('标记无需回复', 'secondary', 'sm', 'check'))
    tl = col(row(nowrap(fx['no'], 12, T['ink3'], 600) + state(fx['status']) + nowrap('· %s' % fx['store'], 12, T['ink3']), 6) +
             fmail + build_tickets.ev(fx['last_in'][6:], '系统', '新建工单，状态「待回复」；来源生产厂，不计工单量与 SLA') +
             auto_reply_card(P1_AUTO_REPLY) + build_tickets.ev(P1_AUTO_REPLY['at'][6:], '系统', '自动回复不算回复，工单保持「待回复」'), 9)
    sx = P1_SUPPLIER_MAIL
    sstore = [s for s in STORES if s['name'] == sx['store']][0]
    sav = avatar(icon('truck', 14, T['flow'], 2), 'violet', 28)
    smail = message(sx['customer'], '邮件 · %s' % sx['at'][6:],
                    mail_hdr('发件人 %s → %s' % (sx['from'], sstore['mailbox'])) + '<b>%s</b><br>%s' % (sx['subject'], sx['body']), 'in', sav,
                    build_tickets.source_badge('其他供应商', 10) + chip('不计（其他供应商）', 'muted', 10) + spacer() + btn('标记无需回复', 'secondary', 'sm', 'check'))
    return mini(col(grid(slab + tl, template='316px minmax(0, 1fr)', gap=20, extra='align-items: start;') + smail, 16), VW, 600, pad='20px')


def i18_events():
    """补充小样（待办 17，Q6 e）：其余事件行与状态流转的写法——重开、没有引起状态变化的标记与撤销、引起状态变化的撤销、按时关闭两种。
    撤销不删原来那行，追加一行。"""
    rows_ = ''.join(build_tickets.ev(at[6:], actor, t) for at, actor, t, _ in P1_EVENT_KINDS)
    steps = []
    for _, _, _, f in P1_EVENT_KINDS:
        if not f:
            continue
        s, when, trig = f
        head = chip('已关闭', 'muted', 11) if s == '已关闭' else state(s)
        steps.append((row(head + nowrap(trig, 11, T['ink3']), 6), when, 'closed' if s == '已关闭' else 'done'))
    flow = card(build_tickets.vflow(steps, 3), title='状态流转 · 写法示例', extra=nowrap('取自不同工单', 11, T['ink3']), pad='12px 16px', gap=8)
    left = card(col(rows_, 9), title='全程记录 · 事件行写法示例', extra=nowrap('取自不同工单', 11, T['ink3']), pad='12px 16px', gap=10)
    return mini(grid(left + flow, template='minmax(0, 1fr) 340px', gap=20, extra='align-items: start;'), VW, 280, pad='20px')


def i18_toasts():
    """补充小样（待办 17）：标记与撤销的浮层——工单还有别的未回复来信（不转已解决）、标记失败可重试、被拒（已被别人标记等）、撤销已超时。"""
    retry = btn('立即重试', 'link', 'sm')
    ts = col(toast('success', '已标记无需回复', undo=5, remain=5) +
             toast('error', '标记无需回复失败：网络不可用', '这封来信仍未标记', action=retry) +
             toast('error', '标记无需回复失败：这封来信已被陈晨标记无需回复', '已刷新为最新内容。') +
             toast('error', '撤销失败：已超过撤销时限，这封来信保持无需回复', '已刷新为最新内容。'), 10, 'align-items: flex-start;')
    return mini(ts, VW, 400, pad='20px')


def i18_missing():
    """补充小样（待办 17，Q5）：P05 的 G2（其他店铺的工单，按店铺范围写）与 G3（第一阶段没有全局搜索，只有「返回工单列表」）。"""
    g2 = card(no_permission('没有访问权限', P1_G2_DESC, btn('返回首页', 'primary', 'md', 'chev_l')), pad='0px 16px', style='flex: 1; min-width: 0px;')
    g3 = card(empty('search', '找不到这张工单', P1_G3_DESC, btn('返回工单列表', 'primary')), pad='0px 16px', style='flex: 1; min-width: 0px;')
    return mini(row(g2 + g3, 20, 'flex-start'), VW, 300, pad='20px')


def i18():
    frame = stack(('① 第一阶段 P05 · 李婷 · 09-10 09:05 标记致谢来信无需回复之后', build_inbox_scaled(build_tickets.p05_p1())),
                  ('② SLA 结果的写法、来源为生产厂与其他供应商的来信、自动回复，以及未回复来信的「标记无需回复」', i18_kinds()),
                  ('③ 补充小样：待回复（Olivia Turner · Shopify 联系表单 · 内部目标）', build_inbox_scaled(build_tickets.p05_p1('T-20260911-0031'))),
                  ('④ 补充小样：等客户（Priya Raman · Shopify，订单未发货）', build_inbox_scaled(build_tickets.p05_p1('T-20260910-0170'))),
                  ('⑤ 补充小样：已关闭（Priya Raman · 客户未回复）', build_inbox_scaled(build_tickets.p05_p1('T-20260901-0059'))),
                  ('⑥ 补充小样：其余事件行与状态流转的写法', i18_events()),
                  ('⑦ 补充小样：标记与撤销的浮层', i18_toasts()),
                  ('⑧ 补充小样：无权限（其他店铺的工单）与找不到', i18_missing()))
    return variant('I18 第一阶段工单详情',
                   '按 P05「第一阶段」小节：只读，标题区没有重新打开、合并、内部备注、导出记录、添加标签与负责人，元信息写自动关闭预计「已解决 · 7 天无来信将于 09-17 09:00 自动关闭（已解决后无来信）」；客户名不是链接。'
                   '全程记录：我方回复卡写「我方 · amz-direct@forcome.com · 经亚马逊买家消息」（回信来自 Gmail「已发送」，对应不到成员）；每次状态迁移一条事件行（系统 / 李婷）；致谢来信卡写「无需回复 · 李婷 · 09:05」，底部浮层「已标记无需回复 · 工单转已解决 · 撤销 4s」。'
                   '右栏：工单信息（店铺、站点、渠道、进线邮箱、来源、订单号）· 订单（平台镜像 · 最近同步 %s；状态写平台履约状态，右侧「更新于」平台最近更新日期）· SLA 结果（每封来信一行）· 状态流转（每步写状态、时间与触发方，最后一步写关闭原因）。'
                   '② 未关闭工单里未回复的来信卡右上有「标记无需回复」；生产厂、其他供应商来信带来源徽标并写「不计（生产厂）」「不计（其他供应商）」；带 Auto-Submitted 的我方邮件为灰色「自动回复 · 不算回复」。'
                   '③–⑤ 其余状态：来信卡头按渠道写「亚马逊买家消息 / Shopify 联系表单 / 邮件 · 时刻」，我方回复只在亚马逊工单写「经亚马逊买家消息」；SLA 卡头亚马逊「亚马逊 24 小时」、其余「内部目标 24 小时」；'
                   '状态流转卡头与元信息按当前状态（待回复「14 天无新来信将于 … 自动关闭（未识别到回复）」，等客户「等客户 · 7 天无来信将于 …」，已关闭写实际关闭时刻、卡头不写，最后一步为灰色实心）；'
                   'Shopify 订单卡没有「履约方式 · 承诺送达」一行，没有值写「—」，没有关联订单写「未关联订单」。'
                   '⑥ 撤销不删原来的事件行，再追加一行；没有引起状态变化的标记与撤销只写「李婷标记无需回复」「李婷撤销标记无需回复」，状态流转不记。'
                   '⑦ 标记后工单还有别的未回复来信时浮层只写「已标记无需回复」；失败可重试，被拒（已被别人标记、已被回复、工单已关闭）与撤销超时不重试、页面刷新为最新。'
                   '⑧ 其他店铺的工单显示 G2（按店铺范围写，按钮只有「返回首页」），不存在的显示 G3（第一阶段只有「返回工单列表」）。' % P1_OLIVER['order_synced'],
                   frame, VW, trigger='第一阶段打开 P05；画面为 09-10 09:05 李婷标记致谢来信之后。')


# ================================================================ 人工提交审批与转售后确认（D-25）：I20 · I21（底图为完整版收件箱，票 20 D-37）
P2_S = P2_SUBMIT
SARAH_ORDER = P2_S['order']


def page_scaled(page_fn, h, s=0.6111):
    """整页缩小作状态板底图；页面高度按画面高度反推（h / s），避免底图下方露白。"""
    ph = int(h / s) + 1
    return scaled(page_fn(ph), 1440, ph, s)


# ---------------------------------------------------------------- I20 人工提交审批（右侧面板）
I20_W = 540     # 面板宽
I20_H = 1204    # 画面高
I20_ERR_H = 850


def p_sec(n, title, inner, right='', first=False):
    """面板分节：序号圆标 + 标题 | 右侧操作，节与节之间细线分隔。"""
    bd = '' if first else ' border-top: 1px solid %s; padding-top: 12px;' % T['line2']
    return '<div style="display: flex; flex-direction: column; gap: 9px;%s">%s%s</div>' % (bd, sec_head(n, title, False, right), inner)


def item_box(head, body):
    """一项动作：头部（统一动作下拉 + 接口 + 移除）+ 参数。"""
    return '<div style="border: 1px solid %s; border-radius: 8px; background: %s; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;">%s%s</div>' % (
        T['line'], T['surface'], between(head, icon_btn('x', size=26)), body)


def ok_note(t, right=''):
    return between(row(icon('check_c', 14, T['ok_solid'], 2) + nowrap(t, 12, T['ok'], 600), 5), nowrap(right, 11, T['ink4']) if right else '')


def recv_missing():
    """收件人取不到（E-34）：订购超过一个月的亚马逊订单积加不再补充收件人，寄件类动作的收件人转必填，填写记入审计。"""
    return field(BL.lbl_note('收件人', '积加未取到 · 请填写', True),
                 col(grid(input_box(None, '姓名', h=28) + input_box(None, '电话', h=28), template='minmax(0, 1fr) 150px', gap=8) +
                     input_box(None, '街道地址、城市、州、邮编、国家', h=28), 6),
                 hint='订购超过一个月的亚马逊订单，积加不再补充收件人（E-34）；填写记入审计')


def resend_action(err=False, recv=True):
    """创建售后出库单（补发）：发货仓 · 商品 · 数量 · 承运方式 · 收件人（积加补充，票 12 · D16）；库存经积加查询。
    err：承运方式未选。recv=False：积加取不到收件人（E-34），收件人转必填。"""
    stock = INVENTORY[(P2_S['sku'], P2_S['stock_at'])]
    carrier = field('承运方式', select_box(None, '选择承运方式', 'error', h=28), error='请选择承运方式') if err else field('承运方式', select_box(P2_S['carrier'], h=28))
    params = grid(field('商品', select_box('V2 黑色（整机）· %s' % P2_S['sku'], h=28)) + field('数量', input_box(str(P2_S['qty']), h=28, mono=True)) + carrier, 3, 8,
                  template='minmax(0, 1.5fr) 48px minmax(0, 1.2fr)', extra='align-items: start;')
    note = ok_note('%s 库存 %d 件 · 经积加查询 %s' % (P2_S['warehouse'], stock, P2_S['stock_at'][-5:]))
    if recv:
        s = P2_SHIP_TO[SARAH_ORDER]
        rc = kv(row('收件人' + chip('积加', 'neutral', 10), 4), ellipsis('%s · %s · %s' % (s['name'], s['address'], s['phone']), 12, T['ink'], 600))
    else:
        rc = recv_missing()
    head = row(select_box('创建售后出库单（补发）', width='212px', h=28) + nowrap('发货仓', 11, T['ink4']) + select_box(P2_S['warehouse'], width='96px', h=28), 8)
    return item_box(head, params + rc + note)


def refund_action():
    """校验态另加的一项：亚马逊部分退款，金额超过订单金额（E-25）。"""
    amt = ORDERS[SARAH_ORDER]['amount']
    params = grid(field('退款金额', input_box('%.2f' % P2_S['err_refund'], st='error', suffix='USD', h=28, mono=True), error='退款金额超过订单金额 %s（E-25）' % amt) +
                  field('退款原因', select_box('退还运费', h=28)), 2, 8, template='minmax(0, 1.2fr) minmax(0, 1fr)', extra='align-items: start;')
    return item_box(row(select_box('亚马逊部分退款', width='212px', h=28) + chip('SP-API', 'neutral', 11) + nowrap('订单金额 %s' % amt, 11, T['ink4']), 8), params)


def filing_row(kind, value, err=False, hint=None):
    amount = input_box(value, '0.00', 'error' if err else 'default', suffix='USD', h=28, mono=True)
    return grid(field('报备类型', select_box(kind, h=28)) +
                field('金额', amount, error='请填写报备金额' if err else None, hint=hint), 2, 10, template='minmax(0, 1fr) minmax(0, 1fr)', extra='align-items: start;')


def i20_body(err=False):
    freight = money(ORDERS[SARAH_ORDER]['resend_freight'])[1:]
    add = lambda t: link(t, 12, 'plus')
    if err:
        s1 = p_sec(1, '动作', resend_action(True) + refund_action(), add('添加动作'), first=True)
        s2 = p_sec(2, '报备', filing_row('快递费用', freight, hint='易仓运费试算（经积加）') + filing_row('额外赔偿', None, True), add('添加报备'))
        return (banner('danger', '有 3 项需要修改', '已定位到第一个错误「承运方式」；改完后再点「提交审批」。') + s1 + s2 +
                BL.fold_line('3 同时创建售后单 · 4 绑定回复 · 5 审批人与时限', '在下方，无错误'))
    s1 = p_sec(1, '动作', resend_action(), row(nowrap('从统一动作中选，可加多项', 11, T['ink4']) + add('添加动作'), 10), first=True)
    s2 = p_sec(2, '报备', filing_row('快递费用', freight, hint='易仓运费试算 · %s（经积加）' % P2_S['carrier']), add('添加报备'))
    resp = '物流问题'
    rule = row(chip('规则判定', 'accent', 11) + nowrap('轨迹停滞满 5 天或超预计送达（UPS 09-05 起无扫描）· 改选需填理由（R-AS-03）', 12, T['ink2']), 6)
    s3 = p_sec(3, '同时创建售后单（路径 B）',
               grid(field('处理方式', select_box('寄配件 · 易仓有货（按库存）', h=28)) +
                    field('责任类型', select_box(resp, h=28)), 2, 10, extra='align-items: start;') + rule +
               col(kv('承担比例', '%s · 按责任预填' % ratio_words(RATIO_RULE[resp]), bold=False) +
                   kv('协商与索赔', '%s · 向 UPS 索赔（待发起）' % RESP_NOTES[resp][0], bold=False), 4),
               nowrap('按 R-AS-02 规则预填', 11, T['ink4']))
    b_zh, b_en = P2_S['bound_zh'], P2_S['bound_en']
    s4 = p_sec(4, '绑定回复（可选）',
               col(between(nowrap('中文（可编辑）· 已带入回复框里的内容', 11, T['ink3'], 600), nowrap('English · 自动翻译', 11, T['ink4'])) +
                   textarea_box(b_zh, h=60, counter='%d / 1000' % len(b_zh)), 4) +
               col(between(row('<span style="color: %s; font-weight: 700; font-size: 11px;">✦</span>' % T['accent'] + nowrap('英语译文 · 将发送', 11, T['ink3'], 600), 4),
                           link('查看回译', 11)) +  # 译文是 AI 产出，同 I19 回复框标 ✦（R-AI-01，票 12 · D1）
                   '<div style="box-sizing: border-box; border: 1px solid %s; background: %s; border-radius: 8px; padding: 8px 10px; font-size: 13px; line-height: 1.5; color: %s;">%s</div>' % (
                       T['line'], T['subtle'], T['ink'], b_en), 4) +
               reply_type_row('结论性回复') +
               row(icon('clock', 13, T['ink4']) + nowrap('积加回传已推送易仓且未缺货后自动发出；任一动作失败则不发出（R-AP-06）', 11, T['ink3']), 5),
               tg(True, '随审批单发出'))
    # R-SL-05（D-38）：赶不上 SLA 时时限下标出，并给与草稿卡同一行「同时发出进展回复」（默认勾选），取代原先只提示的横幅
    rsl = row(progress_opt() + nowrap('确认（I8）后与审批一起提交，发出后结束这封来信的 SLA 计时', 11, T['ink3']), 8)
    s5 = p_sec(5, '审批人与时限',
               col(kv('审批人', '客服主管 %s（含报备，R-AP-02）' % P2_S['approver']) +
                   kv('时限', '%d 小时 · %s 前（剩 1 小时同时提醒备用审批人）' % (P2_S['limit_h'], P2_S['deadline'])) +
                   row(late_chip(SARAH_PROGRESS['sla_due'], SARAH_PROGRESS['late_why']) + nowrap('审批 %s 截止，再加积加补发 4 个工作小时' % P2_S['deadline'], 11, T['ink3']), 6), 4) + rsl,
               nowrap('自动计算', 11, T['ink4']))
    return s1 + s2 + s3 + s4 + s5


def i20_drawer(err=False):
    foot = row(nowrap('提交前再确认一次（I8）', 11, T['ink4']) + spacer() + btn('取消', 'secondary') +
               btn('提交审批', 'primary', 'md', icon_right='arrow_r'), 8, extra='flex: 1;')
    return BL.drawer('提交审批 · %s' % P2_S['ticket'], i20_body(err), foot, I20_W,
                     '%s · %s %s · %s · 合成一张审批单（R-AP-01）' % (SARAH_T['customer'], SARAH_T['channel'], SARAH_T['site'], SARAH_T['store']))


def i20_extra():
    """补充小样（票 12 · D16、#19）：工单已挂未结束的审批单时面板顶部的提示；积加取不到收件人时的收件人字段（E-34）。均为面板局部，宽度同面板。"""
    no = 'T-20260910-0195'
    ap = next(a for a in APPROVALS if a['no'] == P2_OPEN_APPROVAL[no])
    top = banner('info', '本工单已有审批单 %s · %s' % (ap['no'], ap['status']),
                 '%s %s提交：%s。仍可提交新的审批单。' % (ap['at'], ap['by'], ' · '.join('%s %s' % (k, v) for k, v, _ in ap['filings'])), link('查看审批单', 12))
    lbl = lambda t: nowrap(t, 12, T['ink3'], 600)
    inner = col(col(lbl('面板顶部 · %s（%s）挂着 %s 时打开' % (TK[no]['customer'], no, ap['no'])) + top, 6) +
                col(lbl('① 动作 · 订购超过一个月的亚马逊订单（示意）') + resend_action(recv=False), 6), 16)
    return mini('<div style="width: %dpx;">%s</div>' % (I20_W, inner), VW, 420, pad='20px')


def i20():
    a = BL.drawer_over(page_scaled(build_inbox.p01, I20_H), i20_drawer(), VW, I20_H)
    b = BL.drawer_over(page_scaled(build_inbox.p01, I20_ERR_H), i20_drawer(True), VW, I20_ERR_H)
    frame = stack(('① 李婷在 Sarah Mitchell 工单的审批卡点「修改审批项」（底图为完整版收件箱 P01）：已预填补发 + 快递费用报备 + 绑定回复', a),
                  ('② 校验态：动作参数缺失、报备金额为空、退款金额超过订单金额（E-25）', b),
                  ('③ 补充小样：工单已挂审批单时的顶部提示；积加取不到收件人时收件人必填（E-34）', i20_extra()))
    return variant('I20 人工提交审批',
                   '右侧面板「提交审批 · %s」，从上到下五节：① 动作（从统一动作中选，可加多项）：创建售后出库单（补发）· %s · V2 黑色 ×%d · %s，旁注库存（经积加查询）；'
                   '② 报备：快递费用 %s（易仓运费试算）；③ 同时创建售后单（路径 B，只在含报备或寄件动作时出现）：处理方式 寄配件 · 易仓有货，责任按规则判定为物流问题，改选需填理由（R-AS-03），承担比例按责任预填（%s，不协商，向 UPS 索赔）；'
                   '④ 绑定回复（可选）：从回复框带入中文、英语译文将发送，回复类型「结论性回复」，积加回传已推送易仓且未缺货后自动发出；⑤ 审批人与时限自动计算（客服主管 %s · %d 小时 · %s 前）；'
                   '赶不上 SLA 时标「赶不上 SLA」并给「同时发出进展回复」一行（默认勾选，✦ 已按 K24 模板起草，可查看、可改、可取消；R-SL-05，v2.47 D-38）。'
                   '底部「提交审批」进入 I8 确认，确认后浮层与 5 秒撤销同 I8；转人工工单人工提交后保持转人工并进入「审批中」分段（D-11、AC-AP-21）。'
                   'AI 草稿带出的审批项在草稿卡上直接提交（I27）；要增删审批项时点审批卡「修改审批项」，打开本面板并预填草稿的审批项与绑定回复，提交后同草稿提交（工单转待审批）。'
                   '② 校验在点「提交审批」时进行：字段下方报错，顶部写错误数，提交按钮保持可点并定位到第一个错误；校验通过才进入 I8。'
                   '寄件类动作显示积加补充的收件人（姓名 · 地址 · 电话）；③ 工单已挂着未结束的审批单时，面板顶部提示「本工单已有审批单 AP-… · 待审批」，仍可提交；'
                   '订购超过一个月的亚马逊订单积加取不到收件人，收件人写「积加未取到 · 请填写」并转必填（E-34）。'
                   '报备的产品成本取 SKU 成本表；报备金额折算美元时，费用发生日及之前都没有汇率则不能提交（E-20）。' % (
                       P2_S['ticket'], P2_S['warehouse'], P2_S['qty'], P2_S['carrier'], money(ORDERS[SARAH_ORDER]['resend_freight']),
                       ratio_words(RATIO_RULE['物流问题']), P2_S['approver'], P2_S['limit_h'], P2_S['deadline']),
                   frame, VW, trigger='在转人工工单的回复框点「提交审批」，或在草稿审批卡点「修改审批项」（本例为 Sarah Mitchell 工单，演示时刻 %s）。' % NOW[-5:])


# ---------------------------------------------------------------- I21 转售后确认（弹窗）
I21_H = 720
OLIVIA_T = TK[P2_ESCALATE['ticket']]


def attach_row(name, kind, note, at):
    """来信附件一行：勾选 + 缩略图标（照片 / 视频）+ 文件名与说明 + 来信时刻。"""
    thumb = '<div style="width: 36px; height: 28px; border-radius: 6px; background: %s; border: 1px solid %s; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">%s</div>' % (
        T['subtle'], T['line'], icon('image' if kind == '照片' else 'eye', 15, T['ink3']))
    return '<div style="display: flex; align-items: center; gap: 10px; border: 1px solid %s; background: %s; border-radius: 8px; padding: 6px 10px;">%s%s%s%s</div>' % (
        T['accent_line'], T['accent_bg'], cbox(True), thumb, col(nowrap(name, 12, T['ink'], 600) + nowrap('%s · %s' % (kind, note), 11, T['ink3']), 1) + spacer(),
        nowrap('%s 来信' % at, 11, T['ink4']))


def i21_base(h):
    """I21 底图：完整版收件箱选中 Olivia Turner，中栏为她 15:46 的回信（附件条）与 ✦ 草稿（C 版「转售后确认」推荐）；票 20 D-37 由第二阶段收件箱换成完整版。"""
    f = P2_OLIVIA_FOLLOWUP
    t = dict(OLIVIA_T, sla_left=P2_ESCALATE['sla_left'], sla_level='normal', tags=[])
    head = conv_head(t, '婷', actions=btn('内部备注', 'secondary', 'sm', 'message') + icon_btn('more', 'secondary', 28))
    two = grid('<div>%s</div>' % f['en'] + build_inbox.zh_col(f['zh'], '%s 生成 · 依据英语原文' % f['at']),
               gap=14, template='minmax(0, 1.2fr) minmax(0, 1fr)')
    msg = customer_msg('Olivia Turner', 'Gmail · support@forcome.com · %s' % f['at'], two, '', seg(['并排', '原文', '译文'], '并排', 'sm'),
                       attachments=f['attachments'])
    body = body_box(text("Hi Olivia, thank you for the photo and the video. Since suction is still weak after the filter dried for a full day, "
                         "<span style=\"background: %s; border-bottom: 1.5px dashed %s;\">we'll ask our after-sales team to check it</span> and get back to you." % (T['track'], T['ink4']), 13), pad='8px 12px')
    reply = draft_card('%s 生成 · 依据来信附件与排查树' % f['at'], olivia_tabs('C'), '', body, '', check_row(),
                       todo_after([('转售后确认', '发出时 · 系统创建待确认售后单，等售后负责人 王磊 确认')]), act_foot(btn('发送', 'primary', 'md', 'send'), note=None))
    mid = middle(head, msg + reply, pad='10px 20px', gap=10)
    o = ORDERS[OLIVIA_T['order']]
    right = right_column(build_inbox.cust_sec('Olivia Turner', 'OT', OLIVIA['email'], OLIVIA['summary'], OLIVIA['summary_basis']) +
                         rsec('订单', col(between(nowrap(OLIVIA_T['order'], 13, T['ink'], 700), state('已签收')) + kv('商品', '%s · %s' % (o['item'], o['amount'])) +
                                          kv('保修', '保修期内 · 已购买 %s' % o['age'], 'success'), 4), extra=link('Shopify 后台', 12, 'external')) +
                         rsec('关联售后 / 审批', '', extra=nowrap('暂无', 11, T['ink4']), collapsed=True) +
                         rsec('工单信息', col(kv('店铺', OLIVIA_T['store']) + kv('负责人', '李婷') + kv('重复联系', '0 次'), 6), last=True))
    return app('liting', '收件箱', ['收件箱', '待处理', OLIVIA_T['no']], three_col(queue_column(OLIVIA_T['no']), mid, right), h=h)


def i21_dialog(prefill=True):
    """prefill：故障描述与涉及配件由模型从来信抽取预填（✦ + 抽取时刻与依据，可改，D-29 ⑥）；False 为模型不可用时留空、由坐席填写（票 12 #25）。"""
    e, f = P2_ESCALATE, P2_OLIVIA_FOLLOWUP
    o = ORDERS[OLIVIA_T['order']]
    atts = col(''.join(attach_row(n, k, d, f['at']) for n, k, d in f['attachments']), 6)
    if prefill:
        stamp = ai_stamp('%s 从来信抽取' % e['prefill_at'], '依据 %d 封来信 · 可改' % e['prefill_letters'])
        desc = textarea_box(e['desc'], h=60, counter='%d / 500' % len(e['desc']))
        part = select_box('✦ %s · %s' % (PARTS[e['part']], e['part']))
    else:
        stamp = row(icon('info', 12, T['ink4']) + nowrap('模型暂不可用，未预填，请填写', 11, T['ink4']), 4)
        desc = textarea_box(None, '描述客户遇到的故障、出现时间与频率', h=60, counter='0 / 500')
        part = select_box(None, '选择配件')
    body = (field(row(BL.lbl_note('故障描述', '', True) + stamp, 6), desc) +
            field(BL.lbl_note('来信附件', '多选 · 取自本工单来信', False), atts) +
            field(BL.lbl_note('已做的排查', '可选', False), textarea_box(e['checked'], h=40)) +
            field(row(BL.lbl_note('涉及配件', '可选 · 按订单商品选', False) + (stamp if prefill else ''), 6), part,
                  hint='订单 %s · %s' % (OLIVIA_T['order'], o['item'])) +
            banner('info', '生成待确认售后单（路径 A，没有发起人）', '由售后负责人王磊在 P08 确认责任与处理方式；王磊收到站内通知。工单转等内部。'))
    return dialog('转售后确认 · %s %s' % (OLIVIA_T['no'], OLIVIA_T['customer']), body,
                  btn('取消', 'secondary') + btn('转售后确认', 'primary', 'md', 'box'), 540, None,
                  '%s · %s · 订单 %s。确认后由售后负责人判断责任与处理方式。' % (OLIVIA_T['channel'], OLIVIA_T['store'], OLIVIA_T['order']))


def i21_after():
    """确认后：工单转等内部（原因「待售后确认 S-…」），关联售后多一张待确认单，浮层提示。"""
    e = P2_ESCALATE
    t = dict(OLIVIA_T, status='等内部', sla_left=e['sla_left'], sla_level='normal', tags=[])
    head = conv_head(t, '婷', actions=btn('内部备注', 'secondary', 'sm', 'message') + icon_btn('more', 'secondary', 28))
    ascard = '<div style="width: 330px; flex-shrink: 0; box-sizing: border-box; border: 1px solid %s; border-radius: 12px; background: %s; padding: 10px 12px; display: flex; flex-direction: column; gap: 4px;">%s%s%s%s</div>' % (
        T['line'], T['surface'], between(text('关联售后 / 审批', 13, T['ink'], 600), nowrap('1 张', 11, T['ink3'])),
        between(nowrap(e['no'], 12, T['accent'], 700), state('待确认')), text('确认责任与处理方式 · 等售后负责人 王磊', 12, T['ink'], 600),
        muted('路径 A · 没有发起人 · %s 李婷转售后确认' % e['at'], 12))
    left = col(event_line(e['at'], '李婷转售后确认 · 工单转等内部（关联售后单 %s 待确认）' % e['no']) +
               muted('客户 %s 这封来信的内部目标 SLA 仍在计时（剩 %s），需要时另发进展回复。' % (P2_OLIVIA_FOLLOWUP['at'], e['sla_left']), 12), 10, 'flex: 1; min-width: 0px; padding-top: 4px;')
    ts = '<div style="position: absolute; right: 20px; bottom: 16px;">%s</div>' % toast(
        'success', '已转售后确认 %s · 等王磊确认' % e['no'], '王磊已收到站内通知，在 P08 确认责任与处理方式。')
    inner = '<div style="background: %s; border-bottom: 1px solid %s;">%s</div>' % (T['surface'], T['line'], head) + \
        '<div style="padding: 14px 20px; display: flex; gap: 16px; align-items: flex-start;">%s%s</div>' % (left, ascard) + ts
    return mini(inner, VW, 370, T['subtle'])


def i21():
    a = scrim_frame(page_scaled(i21_base, I21_H), i21_dialog(), h=I21_H)
    c = scrim_frame(page_scaled(i21_base, I21_H), i21_dialog(False), h=I21_H)
    frame = stack(('① 李婷在 Olivia Turner 工单点「转售后确认」（%s 来信附照片与视频之后；底图为完整版收件箱）' % P2_OLIVIA_FOLLOWUP['at'], a),
                  ('② 确认后：工单转等内部，关联售后多一张待确认单', i21_after()),
                  ('③ 补充小样：模型不可用时打开——故障描述与涉及配件留空，由坐席填写', c))
    return variant('I21 转售后确认',
                   '弹窗「转售后确认 · %s %s」：故障描述（必填）· 来信附件多选（照片、视频，取自本工单来信，默认全选）· 已做的排查（可选）· 涉及配件（可选，按订单商品选）；'
                   '说明「生成待确认售后单（路径 A，没有发起人），由售后负责人王磊在 P08 确认责任与处理方式；工单转等内部」。'
                   '故障描述与涉及配件打开时由模型从来信文字抽取预填（不读附件内容，只知道有没有附件与类型，v2.50），标 ✦「%s 从来信抽取 · 依据 %d 封来信 · 可改」，配件下拉值前加「✦ 」；③ 模型不可用时两项留空，写「模型暂不可用，未预填，请填写」。'
                   '底图来信卡下方为附件条（照片、视频，点开预览），译文标 ✦ 与生成时间；草稿 C 版「转售后确认」发出时由系统创建同一张待确认单，不发回复只转时用本弹窗。'
                   '确认后浮层「已转售后确认 %s · 等王磊确认」，工单状态转等内部（关联售后单 %s 待确认），王磊收到站内通知（AC-AS-36）。坐席、客服主管可用；AI 排查两轮未解决时自动创建，按钮保留。' % (
                       OLIVIA_T['no'], OLIVIA_T['customer'], P2_ESCALATE['prefill_at'], P2_ESCALATE['prefill_letters'], P2_ESCALATE['no'], P2_ESCALATE['no']),
                   frame, VW, trigger='坐席或客服主管在工单上点「转售后确认」。本例在演示时刻之后：Olivia Turner %s 回信说滤芯早已清洗并晾干 24 小时、吸力仍弱，附照片与视频；李婷 %s 转售后确认。' % (
                       P2_OLIVIA_FOLLOWUP['at'], P2_ESCALATE['at']))


# ================================================================ 完整版补齐（D-31，票 12）：I22「更多」菜单与负责人 · I23 标记解决、关闭、重开与新建 · I24 状态标记与我方回复卡
def sub(t):
    """局部画面里的小标题（同 I19 回复框局部的写法）。"""
    return text(t, 12, T['ink3'], 600)


def note_(t):
    return row(icon('info', 13, T['ink4']) + text(t, 12, T['ink3']), 6, 'flex-start')


def head_strip(head):
    """会话标题区（白底 + 下边线），放在局部画面顶部。"""
    return '<div style="background: #ffffff; border-bottom: 1px solid %s;">%s</div>' % (T['line'], head)


def popover(title, body, foot, width=280):
    """按钮下方弹出的小面板（shadcn Popover，与下拉菜单同一套圆角、描边、阴影）。"""
    return ('<div style="width: %dpx; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 12px; box-shadow: %s; padding: 12px 14px; '
            'display: flex; flex-direction: column; gap: 10px;">%s%s%s</div>') % (width, T['line'], SHADOW_MD, text(title, 13, T['ink'], 700), body, foot)


# ---------------------------------------------------------------- I22「更多」菜单与负责人
def i22_menus():
    t = TK[MORE_DEMO['ticket']]
    dis = {'转人工': MORE_DEMO['escalated'], '合并': merge_why(t)}
    lead_dis = dict(dis, **{'强制接手': MORE_DEMO['force_none']})
    head = conv_head(t, '晨', actions=btn('内部备注', 'secondary', 'sm', 'message') + icon_btn('more', 'secondary', 28, active=True))
    agent = col(sub('坐席（陈晨）') + more_menu('坐席', dis), 6)
    lead = col(sub('客服主管（周敏）') + more_menu('客服主管', lead_dis), 6)
    tips = col(sub('置灰项悬停说明') + tooltip('转人工：%s' % dis['转人工']) + tooltip('合并：%s' % dis['合并']) + tooltip('强制接手：%s' % lead_dis['强制接手']),
               8, 'flex: 1; min-width: 0px;')
    body = '<div style="padding: 14px 20px; display: flex; gap: 24px; align-items: flex-start;">%s%s%s</div>' % (agent, lead, tips)
    return mini(head_strip(head) + body, VW, 470, T['subtle'])


def i22_claim():
    t = TK['T-20260910-0176']  # Emily Chen：负责人为空
    return mini(head_strip(conv_head(t, '')) + '<div style="padding: 12px 20px;">%s</div>' % note_(
        '负责人为空时标题区负责人位置显示「未分配 · 认领」；点「认领」负责人即为自己，按钮随之消失。「认领」不在「更多」菜单里。'), VW, 160, T['subtle'])


REASSIGN_SUB_TOP = 183  # 子菜单与「改派」一项对齐：菜单内边距 5 + 前 5 项 × 33 + 两条分隔线 × 9 - 子菜单内边距 5


def i22_reassign():
    """单张工单改派（客服主管，D-32 ⑦）：「更多 → 改派」展开子菜单，每人后面写当前未结工单数；点了即生效，给 5 秒撤销。
    接手人只列店铺范围包含该店铺的在职坐席与客服主管，不含现负责人（票 07）。"""
    r = REASSIGN_DEMO
    t = TK[r['ticket']]
    load = owner_load()
    people = [(p, load.get(p.split('（')[0], 0)) for p in r['options']]
    dis = {'合并': merge_why(t), '强制接手': MORE_DEMO['force_none']}
    m = more_menu('客服主管', dis, active='改派')
    sub_ = '<div style="margin: %dpx 0px 0px -6px;">%s</div>' % (REASSIGN_SUB_TOP, reassign_submenu(t['store'], people))
    ts = toast('success', '已改派 %s' % t['no'], '负责人：%s → %s，已记入审计日志。' % (r['from'], r['to'].split('（')[0]), undo=5, remain=4)
    body = '<div style="padding: 14px 20px; display: flex; align-items: flex-start;">%s%s%s%s</div>' % (
        m, sub_, spacer(), '<div style="align-self: flex-end;">%s</div>' % col(sub('点「陈晨」后（周敏视角）') + ts, 6))
    head = head_strip(conv_head(t, '婷', actions=btn('内部备注', 'secondary', 'sm', 'message') + icon_btn('more', 'secondary', 28, active=True)))
    return mini(head + body, VW, 470, T['subtle'])


def i22_priority():
    r = REASSIGN_DEMO
    t = TK[r['ticket']]
    opts = option_list([priority(p) for p in ('紧急', '高', '普通')], priority(t['priority']), 168)
    left = col(sub('「调整优先级」展开 · 当前「%s」' % t['priority']) + opts, 6)
    right = col(sub('调整优先级成功后的浮层') +
                toast('success', '已调整优先级 %s' % t['no'], '优先级：%s → 紧急，已记入审计日志。' % t['priority']), 8)
    return mini(row(left + right, 40, 'flex-start'), VW, 190, pad='20px')


def i22_batch():
    sel = [TK[n] for n in ('T-20260910-0192', 'T-20260910-0195')]
    pop = popover('改派 %d 张工单' % len(sel),
                  field('接手人', select_box('陈晨（坐席）', h=28), True, hint='只列店铺范围同时包含 %s 的在职坐席与客服主管' % '、'.join(t['store'] for t in sel)),
                  row(spacer() + btn('取消', 'secondary', 'sm') + btn('改派 %d 张' % len(sel), 'primary', 'sm'), 8), 320)
    return mini(col(build_tickets.batch_bar(len(sel)) + '<div style="padding-left: 118px;">%s</div>' % pop, 6), VW, 284, pad='20px')


def i22():
    frame = stack(('① 「更多」菜单按角色：Mateo Rivas 的工单（转人工）', i22_menus()),
                  ('② 负责人为空：标题区「未分配 · 认领」（Emily Chen）', i22_claim()),
                  ('③ 改派（客服主管）：周敏在 Sarah Mitchell 的工单点「更多 → 改派」，子菜单里点「陈晨」即改派', i22_reassign()),
                  ('④ 调整优先级（客服主管）与结果浮层', i22_priority()),
                  ('⑤ P04 批量改派：点「改派」选接手人（一次改几张要看清，保留选择器）', i22_batch()))
    return variant('I22 「更多」菜单与负责人',
                   '工单「更多」菜单收件箱（P01–P03）与 P05 共用一处定义（D-31 ④）。坐席：转人工（等客户、等内部、等外部的工单也能手动拉回）· 转客服主管 · 标记解决 · 合并 · 关闭工单；'
                   '客服主管另加 改派 · 调整优先级 · 强制接手（他人编辑中时接手，I6）。不能用的项置灰，悬停说明原因：已是转人工「工单已是转人工」，没有可合并的工单时写明原因（AC-TK-10；标题区不放「合并」，D-32 ②），没有人在编辑「没有其他人在编辑这张工单」。'
                   '② 「认领」不在菜单里：负责人为空时标题区负责人位置显示「未分配 · 认领」，点后负责人为自己。'
                   '③ 改派（D-32 ⑦）：「更多 → 改派」展开子菜单，每人一行「姓名（角色）」，右侧写当前未结工单数；只列店铺范围包含该店铺的在职坐席与客服主管（不含现负责人），说明写在子菜单底部。点了即改派，不弹确认，浮层写变更前后并带 5 秒撤销，记入审计。'
                   '④ 调整优先级：紧急 · 高 · 普通，当前项打勾；成功后浮层写变更前后，记入审计。⑤ P04 批量改派保留选择器：点「改派」弹出选择接手人，只列店铺范围包含所选全部工单店铺的成员，按钮写明张数。',
                   frame, VW, trigger='工单标题区点「更多」；负责人为空的工单；客服主管改派、调整优先级，或在 P04 选中多行后点「改派」。')


# ---------------------------------------------------------------- I23 标记解决、关闭、重开与新建
def i23_resolve():
    # 标记解决之后是已解决，SLA 写「—」（等客户时写「已回复」，prd_c P04）
    t = dict(TK[RESOLVE_DEMO['ticket']], status='已解决', sla_left='—')
    ts = toast('success', '已标记解决', '7 天无来信将于 %s 自动关闭' % RESOLVE_DEMO['close_at'], undo=5, remain=4)
    inner = head_strip(conv_head(t, '晨')) + '<div style="position: absolute; right: 20px; bottom: 16px;">%s</div>' % ts
    return mini(inner, VW, 210, T['subtle'])


def i23_close():
    t = TK[RESOLVE_DEMO['ticket']]
    why = merge_why(t)
    m = more_menu('坐席', {'合并': why} if why else None)
    reasons = '<div style="margin: 138px 0px 0px -4px;">%s</div>' % option_list(CLOSE_REASONS, '客户未回复', 168)
    ts = toast('success', '已关闭 %s' % t['no'], '关闭原因：客户未回复', undo=5, remain=5)
    return mini(row(m + reasons + spacer() + '<div style="align-self: flex-end;">%s</div>' % ts, 0, 'flex-start', extra='flex: 1;'), VW, 330, pad='20px')


def i23_batch():
    sel = [TK[n] for n in ('T-20260910-0192', 'T-20260910-0195')]
    tags = col(''.join('<div style="padding: 3px 0px;">%s</div>' % checkbox(n, n == '物流停滞') for n, _d, _c, _s in TAG_LIBRARY), 0)
    tag_pop = popover('添加标签 · 已选 %d 张' % len(sel), tags + muted('每张工单最多 5 个标签', 12),
                      row(spacer() + btn('取消', 'secondary', 'sm') + btn('添加', 'primary', 'sm'), 8), 240)
    close_pop = option_list(CLOSE_REASONS, '客户未回复', 168)
    ts = toast('success', '已关闭 %d 张工单' % len(sel), '关闭原因：客户未回复', undo=5, remain=5)
    pops = '<div style="position: relative; height: 236px;">%s%s</div>' % (
        abs_(col(sub('「添加标签」展开') + tag_pop, 6), 'left: 190px; top: 0px;'),
        abs_(col(sub('「关闭」展开') + close_pop, 6), 'right: 130px; top: 0px;'))
    return mini(col(build_tickets.batch_bar(len(sel)) + pops + '<div style="display: flex; justify-content: flex-end;">%s</div>' % ts, 8), VW, 400, pad='20px')


def reopen_dialog():
    t = TK[REOPEN_DEMO['ticket']]
    ctrl = field('原因', textarea_box(None, '写明为什么重新打开，例如客户在电话里反馈问题仍在', 'error', h=72), True, error='请填写重新打开的原因')
    return dialog('重新打开 %s？' % t['no'], ctrl + muted('重新打开后工单回到「分诊中」，重新做五步处理。', 12),
                  btn('取消', 'secondary') + btn('重新打开', 'primary', 'md', 'refresh'), 460, None,
                  '%s · 已解决 · 7 天无来信将于 09-17 09:00 自动关闭' % t['customer'])


I23_NEW_H = 760


def new_ticket_drawer():
    n = NEW_TICKET_DEMO
    o = ORDERS[n['order']]
    msg = col(row(nowrap('语言', 12, T['ink3']) + select_box('English', width='104px', h=28) + tg(False, '用中文写，自动译成英语'), 8) +
              textarea_box(n['body'], st='focus', h=96, counter='%d / 2000' % len(n['body'])), 8)
    body = (field('店铺', select_box(n['store']), True) +
            field('客户', input_box('%s · %s' % (n['customer'], OLIVIA['email']), icon_name='search'), True, hint='搜索客户档案，或直接输入邮箱') +
            field(BL.lbl_note('关联订单', '可选', False), select_box('%s · %s · %s 下单' % (n['order'], o['item'], o['date']))) +
            field('发件邮箱', input_box(n['from'], st='readonly'), hint='按店铺的进线邮箱发出') +
            field('主题', input_box(n['subject']), True) +
            field('首封消息', msg, True))
    foot = row(nowrap('发出后工单为「等客户」，不计 SLA', 11, T['ink4']) + spacer() + btn('取消', 'secondary') + btn('发出', 'primary', 'md', 'send'), 8, extra='flex: 1;')
    return BL.drawer('新建工单', body, foot, 480, '选择店铺、客户与关联订单，写首封消息发出')


def i23():
    frame = stack(('① 标记解决：陈晨在 Sofía Márquez 的工单（等客户）点「更多 → 标记解决」', i23_resolve()),
                  ('② 关闭工单：「更多 → 关闭工单」展开关闭原因，选后直接关闭', i23_close()),
                  ('③ P04 批量条：添加标签与关闭（两个弹层分开画，不同时展开）', i23_batch()),
                  ('④ 重新打开（P05，Oliver Grant）：原因为空时点「重新打开」', scrim_frame(build_inbox_scaled(build_tickets.p05()), reopen_dialog())),
                  ('⑤ 新建工单：周敏在 P04 点「新建工单」', BL.drawer_over(page_scaled(build_tickets.p04, I23_NEW_H), new_ticket_drawer(), VW, I23_NEW_H)))
    return variant('I23 标记解决、关闭、重开与新建',
                   '① 标记解决（转人工、等客户、等内部、等外部可用）：工单转已解决，浮层「已标记解决 · 7 天无来信将于 %s 自动关闭」带 5 秒撤销（D-20 ①、D-31 ①）；撤销后回到标记前的状态，自动关闭计时取消。'
                   '② 关闭工单：「更多」里展开关闭原因（%s），选后直接关闭，不弹确认，5 秒撤销浮层（G5）。'
                   '③ P04 批量条：「添加标签」从标签库多选，每张工单最多 5 个，超过时提示（示例标签库只有 4 个，画不出超限）；「关闭」展开同一组关闭原因，选后对所选全部工单执行，浮层「已关闭 2 张工单」带撤销。'
                   '④ 重新打开（P05，已解决或关闭 30 天内）：原因必填，为空时字段下方报错；确认后工单回到分诊中。'
                   '⑤ 新建工单（P04 右上；从 P06「新建工单（预填该客户）」进入时店铺与客户已预填）：右侧抽屉 店铺 · 客户（搜索档案或输入邮箱）· 关联订单（可选）· 发件邮箱（按店铺进线邮箱，只读）· 主题 · 首封消息（可用中文写，自动翻译）；'
                   '发出后工单为等客户、不计 SLA（AC-TK-16）。' % (RESOLVE_DEMO['close_at'], ' / '.join(CLOSE_REASONS)),
                   frame, VW, trigger='坐席或客服主管标记解决、关闭、重新打开工单，在 P04 批量添加标签、批量关闭或新建工单（③⑤ 示例为客服主管周敏）。')


# ---------------------------------------------------------------- I24 状态标记与我方回复卡
def i24_marks():
    s = dict(TK[WAIT_EXT_DEMO['ticket']], status='等外部', waiting=WAIT_EXT_DEMO['waiting'], sla_left='已回复', sla_level='none')
    m = dict(TK[EXEC_FAIL_DEMO['ticket']], exec_fail=True, sla_left='10h 17m')
    q = lambda r: '<div style="width: 308px; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 12px; padding: 6px 8px;">%s</div>' % (T['line'], r)
    rows_ = row(col(sub('队列「等待中」· %s 发出 B 版并选「等外部」之后' % WAIT_EXT_DEMO['at']) + q(queue_row(s, status_html=build_tickets.ticket_status(s))), 6) +
                col(sub('队列「待审批」· %s 审批单执行失败之后' % EXEC_FAIL_DEMO['at']) + q(queue_row(m, status_html=build_tickets.ticket_status(m))), 6), 24, 'flex-start')
    head = head_strip(conv_head(m, '婷', status_html=build_tickets.ticket_status(m)))
    f = dict(FACTORY_TICKET_DEMO)
    cols = [('工单号', 'left'), ('主题', 'left'), ('客户', 'left'), ('状态', 'left'), ('负责人', 'left'), ('SLA 剩余', 'left')]
    trs = [[nowrap(t['no'], 13, T['accent'], 500), ellipsis(t['subject'], 13), build_tickets.customer_cell(t), build_tickets.ticket_status(t, waiting=False),
            nowrap(t['owner'], 13, T['ink4'] if t['owner'] == '未分配' else T['ink']), build_tickets.sla_cell(t)]
           for t in (s, WAIT_EXT_OLD, m, f)]
    tbl = build_tickets.tk_table(cols, trs, '126px minmax(0, 1fr) 130px 120px 44px 180px')
    return col(mini(rows_, VW, 160, pad='16px 20px'), 0) + \
        mini(col(sub('工单标题区（Marcus Lee）') + '<div style="border: 1px solid %s; border-radius: 12px; overflow: hidden;">%s</div>' % (T['line'], head) +
                 sub('P04（局部，只列相关几列）：状态列只写「等外部」，在等谁与已等天数写在 SLA 列；来源不是客户时客户名旁显示徽标') + tbl +
                 muted('等外部满 3 个工作日站内提醒负责人一次（Daniel Brooks 的工单 %s 提醒了%s），之后每满 3 个工作日再提醒，直到离开等外部；没有负责人时提醒客服主管。不自动关闭。' % (
                     WAIT_EXT_OLD['reminded'], WAIT_EXT_OLD['owner']), 12), 6), VW, 420, pad='16px 20px')


def i24_send_ext():
    tabs_html = ver_tabs(SARAH_VERSIONS, 'B', '')
    ext = row(checkbox('发送后转「等外部」', True) + nowrap('在等谁', 12, T['ink3']) + input_box(WAIT_EXT_DEMO['waiting'], width='120px', h=28), 8)
    foot = act_foot(btn('发送', 'primary', 'md', 'send'), extra=ext, note='发送后自动打开下一张')
    dc = draft_card('B 版无审批项 · 可直接发送', tabs_html, '', body_box(paras(DRAFTS['sarah_B']), hint=EDIT_HINT), '', check_row(), '', foot)
    return mini(dc, VW, 338, pad='20px')


def i24_replies():
    f = P2_OLIVIA_FOLLOWUP
    md, vo = MANUAL_REPLY_DEMO, OUTSIDE_REPLY_DEMO
    oliver_via = '经 %s' % next(s['mailbox'] for s in STORES if s['name'] == TK['T-20260904-0098']['store'])
    a = message('李婷', '%s · 10:40 · 排查步骤' % oliver_via,
                "Hi Oliver, sorry about the trouble. Could you try a different 12V socket and check the car's cigarette lighter fuse? If it still won't charge, just reply here and we'll sort it out.",
                'out', avatar('婷', 'grad', 28), ai_badge('A 版 · 未修改', 10))
    b = message(md['by'], '经 %s · %s · %s' % (md['via'], md['at'], md['type']), md['body'], 'out', avatar('晨', 'grad', 28))
    p = message('李婷', '经 amz-direct@forcome.com · %s · 进展回复' % SARAH_PROGRESS['sent_at'], SARAH_PROGRESS['en'], 'out', avatar('婷', 'grad', 28), ai_badge('进展回复 · 随审批发出 · 未修改', 10))
    c = message(vo['from'], vo['at'], vo['body'], 'out', avatar(icon('send', 13, T['ink2'], 2), 'grey', 28), chip('系统外回复', 'muted', 10))
    d = customer_msg('Olivia Turner', 'Gmail · support@forcome.com · %s' % f['at'], f['en'], '', attachments=f['attachments'])
    return mini(col(col(sub('AI 草稿发出 · Oliver Grant 的工单（P05）') + a, 6) + col(sub('AI 草稿发出 · ✦ 起草的进展回复 · Sarah Mitchell 的工单（同 I27 ③，v2.50）') + p, 6) +
                    col(sub('坐席手写 · Mateo Rivas 的工单（演示时刻之后）') + b, 6) +
                    col(sub('系统外回复 · Valeria Ríos 的工单（有人直接在 forcome.mx 邮箱回信）') + c, 6) + col(sub('来信附件 · Olivia Turner 15:46 的来信') + d, 6), 14),
                VW, 720, pad='20px')


def i24():
    frame = stack(('① %s 之后的等外部 · 在等谁；%s 之后的执行失败' % (WAIT_EXT_DEMO['at'], EXEC_FAIL_DEMO['at']), i24_marks()),
                  ('② %s 发送时选「等外部」：Sarah Mitchell 的 B 版（与 I5 的发送失败是另一种情形）' % WAIT_EXT_DEMO['at'], i24_send_ext()),
                  ('③ 我方回复卡三种写法与来信附件条', i24_replies()))
    return variant('I24 状态标记与我方回复卡',
                   '① 等外部写「等外部 · 在等谁」（6.1 补充说明 5）；审批通过但动作执行失败的工单保持原状态，加红色「执行失败」标（E-05、A5）。队列行与工单标题区写「等外部 · 在等谁」，P04 状态列只写「等外部」、在等谁写在 SLA 列（该列原本写「已回复」，D-32 ⑤）；P04 客户列在来源不是客户时于客户名旁显示来源徽标（D-32 ①，示例为已登记生产厂的来信：转人工、不计 SLA）。'
                   '② 发送时勾选「发送后转『等外部』」并写在等谁（例：承运商查件、平台申诉、易仓）；不勾选时按 6.1 转等客户或等内部。等外部没有自动关闭，由客户来信、标记解决或手动转人工离开。'
                   '③ 时间线与收件箱消息区的我方回复卡三种写法（D-31 ⑤）：AI 草稿发出带 ✦ 草稿标「A 版 · 未修改」或「已修改」（✦ 起草的进展回复写「✦ 进展回复 · 随审批发出」或「兜底起草」，再加未修改或已修改，见 P01「我方回复卡」，v2.50）；坐席手写写「发送人 · 经〈进线邮箱〉· 时刻 · 回复类型」，不带 ✦；'
                   '系统外发出带灰色小标「系统外回复」，发送人写邮箱地址，没有回复类型，不计为结论性回复，照旧结束对应来信的 SLA 计时（D-26 ④）。来信附件在正文下方显示附件条（照片、视频、文件，点开预览，可下载）。',
                   frame, VW, trigger='演示时刻之后：李婷 %s 发出 Sarah Mitchell 的 B 版并选等外部；Marcus Lee 的 %s %s 执行失败（同 A5）。回复卡取自不同工单。' % (
                       WAIT_EXT_DEMO['at'], EXEC_FAIL_DEMO['approval'], EXEC_FAIL_DEMO['at']))


# ---------------------------------------------------------------- I25 拒绝与转人工的原因（票 20；16-11、19-5、19-6）
def foot_strip(foot, w):
    """草稿卡底栏局部（浅底），放在原因菜单下方表示按钮位置。"""
    return '<div style="width: %dpx; box-sizing: border-box; background: %s; border: 1px solid %s; border-radius: 12px; padding: 8px 12px;">%s</div>' % (
        w, T['subtle'], T['line2'], foot.replace('padding-top: 10px; border-top: 1px solid %s;' % T['line2'], '', 1))


def i25():
    other = textarea_box('客户要求换成白色款，政策里没有换色的写法', st='focus', h=52) + '<div style="display: flex; justify-content: flex-end; gap: 6px; margin-top: 6px;">%s%s</div>' % (
        btn('取消', 'ghost', 'sm'), btn('转人工', 'primary', 'sm'))
    rej = col(sub('① 点「拒绝草稿」：选原因即拒绝') + reject_menu(active='知识错误') +
              foot_strip(row(btn('提交审批', 'primary', 'sm', icon_right='arrow_r') + btn('转人工', 'secondary', 'sm', 'handoff') + spacer() + btn('拒绝草稿', 'ghost', 'sm', 'x_c', st='hover'), 6), 300), 8)
    hand = col(sub('② 点「转人工」：接手人可选，原因必选；「其他」须写说明') + handoff_menu(active='其他', other=other) +
               foot_strip(row(btn('提交审批', 'primary', 'sm', icon_right='arrow_r') + btn('转人工', 'secondary', 'sm', 'handoff', st='hover'), 6), 300), 8)
    notes = col(sub('说明') +
                note_('修改草稿不用选原因：发出后由 ✦ 按改事实、改承诺、改语气、改动作、改语言归类，进 P19「本周修改建议」；修改后发送不计草稿采纳。') +
                note_('两类原因合并计入 P17「拒绝与转人工原因」卡（16-11）；「知识错误」「AI 知识不足」进 P16 知识缺口（19-5）。'), 10, 'width: 200px;')
    toasts = col(sub('③ 记下之后（3 秒自动消失）') + row(
        toast('success', '已拒绝 A–C 版草稿', '原因：知识错误，已记入知识缺口。回复框已转为手写。') +
        toast('success', '已转人工 T-20260910-0192', '原因：AI 知识不足，已记入知识缺口。草稿留作参考。'), 12, 'flex-start'), 8)
    frame = mini('<div style="padding: 16px 18px; display: flex; flex-direction: column; gap: 14px;"><div style="display: flex; gap: 18px; align-items: flex-start;">%s%s%s</div>%s</div>' % (
        rej, hand, notes, toasts), VW, 660, T["subtle"])
    return variant('I25 拒绝与转人工的原因',
                   '一次点选记下：「拒绝草稿」与「转人工」都从按钮上方弹出原因菜单，点原因即执行，不另弹确认；「其他」展开说明框（转人工的「其他」说明必填）。'
                   '拒绝原因 5 个（知识错误 / 政策不符 / 语气不当 / 信息不全 / 其他，6.2），转人工原因 4 个（AI 知识不足 / 方案不符政策 / 客户情况需人工跟进 / 其他，19-6）；'
                   '「知识错误」「AI 知识不足」写明「记入知识缺口」。菜单可用键盘上下选择、回车确认（shadcn 默认行为，不另设快捷键，D-20 ②）。',
                   frame, VW, trigger='坐席在待审草稿上点「拒绝草稿」或「转人工」（转人工也可从「更多」进入，原因同一组）。')


def build():
    vs = [i1(), i2(), i3(), i4(), i5(), i6(), i7(), i8(), i9(), i10(), i11(), i12(), i13(), i14(), i15(), i16(), i17(), i18()]
    rows_ = ''
    for k in range(0, len(vs), 2):
        pair = vs[k:k + 2]
        rows_ += grid(''.join(pair), template='%dpx %dpx' % (VW, VW), gap=32, extra='align-items: start;')
    # 人工提交审批与转售后确认：I20 面板最高，放右列；I21 在左列（I19 已删去，D-36）
    rows_ += grid(i21() + i20(), template='%dpx %dpx' % (VW, VW), gap=32, extra='align-items: start;')
    # 完整版补齐（D-31）：I22–I24
    rows_ += grid(col(i22() + i24(), 36) + i23(), template='%dpx %dpx' % (VW, VW), gap=32, extra='align-items: start;')
    # AI 部分的补齐 I25–I33（票 20，D-37）在 StatesInboxAI（v2.47 拆出，D-38）
    body = col(rows_, 36)
    leg = row(state('待审草稿') + state('待审批') + state('转人工') + manual_tag() + state('待回复') + state('已失效') + sla('5h 40m', 'warning') + sla('已超时 2h 00m', 'danger'), 6)
    return board('收件箱与工单状态', 'I1–I24：P01–P06 的加载、空、生成、失败、并发、确认、超时、筛选、合并、渠道内容能力、未归属店铺与草稿版本上限状态；第一阶段的工单列表、未归属店铺来信队列与工单详情（I16–I18，D-22、D-24）；'
                 '人工提交审批与转售后确认（I20、I21，D-25）；「更多」菜单与负责人，标记解决、关闭、重开与新建，状态标记与我方回复卡（I22–I24，D-31）。'
                 'AI 部分的补齐 I25–I33 见「收件箱与工单状态 · AI 部分」（D-37，v2.47 拆出，D-38）。画面数据取自 data.py，演示时刻 %s（I9 为 13:15 的画面，I21 为 15:52 的画面）。' % NOW_LABEL,
                 body, 1920, 800, leg)


if __name__ == '__main__':
    save('StatesInbox.dc.html', build())
    print('ok')
