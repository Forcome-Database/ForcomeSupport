# -*- coding: utf-8 -*-
"""收件箱三栏共用部件（P01–P03 与 StatesInbox 共用）。
只用 ui.py 组件与 T 色板组合；本文件新增的组合部件在报告里列出，便于并入组件库。
"""
import sys, os, re
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from ui import *
from data import *

TK = {t['no']: t for t in TICKETS}

# 队列顺序与分段计数取 data.py：INBOX_QUEUE_ORDER / INBOX_NEED_ORDER / INBOX_SEG_COUNTS；来信正文取 data.MSG_IN
QUEUE_ORDER = INBOX_QUEUE_ORDER
SEGMENTS = ['需处理', '待审草稿', '转人工', '待审批', '等待中', '全部']
SEG_OF = {'待审草稿': '待审草稿', '转人工': '转人工', '待审批': '待审批', '等客户': '等待中', '等内部': '等待中', '等外部': '等待中'}
NEED_ORDER = INBOX_NEED_ORDER
SEG_COUNTS = INBOX_SEG_COUNTS


# ---------------------------------------------------------------- 左栏 · 工单队列
def queue_seg(active='需处理', counts=None, segments=None):
    """队列分段：数字在上、名称在下的等分胶囊分段（浅灰轨道，选中白底）。第一个「需处理」= 待审草稿 + 转人工，为默认分段。
    segments 不给时为完整版六段；第二阶段（I19）传 P2_SEGMENTS 四段。"""
    counts = SEG_COUNTS if counts is None else counts
    segments = segments or SEGMENTS
    cells = ''
    for name in segments:
        on = name == active
        n = counts.get(name, 0)
        nc = T['bad'] if (name == '转人工' and n) else (T['accent_ink'] if on else T['ink'])
        cells += ('<div style="display: flex; flex-direction: column; align-items: center; padding: 3px 0px; border-radius: 8px; background: %s; border: 1px solid %s;%s">'
                  '<div style="font-size: 13px; font-weight: 600; color: %s; line-height: 18px; font-variant-numeric: tabular-nums;">%s</div>'
                  '<div style="font-size: 11px; font-weight: %d; color: %s; line-height: 15px; white-space: nowrap;">%s</div></div>') % (
            '#ffffff' if on else 'transparent', T['line'] if on else 'transparent', ' box-shadow: %s;' % SHADOW_XS if on else '', nc, n, 600 if on else 500,
            T['accent_ink'] if on else T['ink3'], name)
    return '<div style="display: grid; grid-template-columns: repeat(%d, minmax(0, 1fr)); gap: 1px; background: %s; border-radius: 8px; padding: 3px;">%s</div>' % (len(segments), T['track'], cells)


P2_SEGMENTS = ['需处理', '审批中', '等待中', '全部']  # 第二阶段收件箱分段（prd_c「收件箱第二阶段」）


def manual_tag(size=11, reason=None):
    """转人工行的原因小标（中性灰）：默认「人工处理」（第二阶段新来信，不是 E-03 的「AI 未处理」）；
    reason 给出时写该原因，如关联售后单需要回复客户时的「售后待回复」（D-27 ①、AC-P2-07）。"""
    return chip(reason or P2_REASON, 'muted', size)


def fail_tag(size=11):
    """「执行失败」标（E-05；审批通过但动作执行失败，工单保持原状态并带此标）：危险色浅底，队列行、标题区、P04 状态列共用。"""
    return chip('执行失败', 'danger', size, 'alert')


def esc_state(size=11):
    """「转人工」减红版：中性底 + 红点（风险已由左侧红条、横幅表达，状态胶囊不再整块红）。"""
    return ('<div style="display: inline-flex; align-items: center; gap: 5px; font-size: %dpx; font-weight: 600; color: %s; background: %s; border: 1px solid %s; border-radius: 6px; padding: 0px 7px; white-space: nowrap; line-height: 18px; flex-shrink: 0;">'
            '<div style="width: 6px; height: 6px; border-radius: 999px; background: %s;"></div>转人工</div>') % (size, T['ink2'], T['track'], T['track'], T['bad_solid'])


def status_chip(st, size=11):
    return esc_state(size) if st == '转人工' else state(st, size)


def sla_chip(t, size=11, left=None, level=None, suffix=True):
    """队列 SLA 胶囊：内部目标写进胶囊（「1h 28m · 内部」），与 P04 一致。"""
    v = left or t['sla_left']
    if suffix and t.get('sla_kind') and (level or t['sla_level']) != 'none':
        v += ' · 内部'
    return sla(v, level or t['sla_level'], size)


def queue_row(t, selected=False, sla_html=None, highlight=None, dense=False, status_html=None, phase2=False):
    """队列卡片：渠道徽标 + 客户名 + SLA / 主题 / 意图 · 状态（· 负面）。
    左侧色条只表示风险（转人工或 highlight='danger' 为红条）；选中改用浅靛蓝底 + 描边，不加色条。情绪只在负面时写「负面」。
    phase2=True（I19）：没有 AI 分诊，不写意图与情绪；全部转人工都是「人工处理」，不表示风险，不加红条。"""
    bar_c = T['bad_solid'] if ((t['status'] == '转人工' and not phase2) or highlight == 'danger') else None
    bar = '<div style="position: absolute; left: 0px; top: 10px; bottom: 10px; width: 3px; border-radius: 0px 3px 3px 0px; background: %s;"></div>' % bar_c if bar_c else ''
    bg = T['accent_bg'] if selected else '#ffffff'
    bd = T['accent_line'] if selected else 'transparent'
    k = 1 if dense else 0  # 紧凑密度：字号小一档（最小 11），行内边距 9 → 6，行距 4 → 2
    s_ = sla_html if sla_html is not None else sla_chip(t, 11 - k, suffix=False)  # 队列列宽有限：内部目标写在第三行右侧
    line1 = between('<div style="display: flex; align-items: center; gap: 7px; min-width: 0px;">%s%s</div>' % (
        channel(t['channel'], t['site'], None, 11 - k), ellipsis(t['customer'], 13 - k, T['ink'], 600)), s_)
    line2 = ellipsis(t['subject'], 13 - k, T['ink'] if selected else T['ink2'], 500 if selected else 400)
    neg = nowrap('负面', 11, T['bad']) if (t['sentiment'] == '负面' and not phase2) else ''
    st = status_html if status_html is not None else status_chip(t['status'], 11 - k)
    inner = nowrap('内部目标', 11, T['ink4']) if (t.get('sla_kind') and t['sla_level'] != 'none' and sla_html is None) else ''
    line3 = between(row(('' if phase2 else nowrap(t['intent'], 12 - k, T['ink3'])) + st + neg, 6), inner)
    return '<div style="position: relative; padding: %s; border-radius: %dpx; border: 1px solid %s; background: %s; display: flex; flex-direction: column; gap: %dpx;">%s%s%s%s</div>' % (
        '6px 10px 6px 11px' if dense else '9px 11px 9px 12px', 12, bd, bg, 2 if dense else 4, bar, line1, line2, line3)


def queue_head(active_seg='需处理', counts=None, mine=False, segments=None):
    return col(between(text('待处理', 14, T['ink'], 600), toggle(mine, '只看我的')) + queue_seg(active_seg, counts, segments), 10)


def queue_list_note(n, extra=''):
    """列表顶部小字：张数 + 排序方式。"""
    return '<div style="display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 2px 6px 4px 6px;">%s%s</div>' % (
        row(icon('sort', 13, T['ink4']) + nowrap('%d 张 · 按 SLA 剩余升序' % n, 11, T['ink4']), 4), extra)


def queue_column(selected_no=None, active_seg='需处理', rows_html=None, counts=None, w=308, mine=False, segments=None):
    if rows_html is None:
        nos = NEED_ORDER if active_seg == '需处理' else QUEUE_ORDER
        rows_html = queue_list_note(len(nos)) + ''.join(queue_row(TK[n], n == selected_no) for n in nos)
        if active_seg == '需处理':
            rows_html += '<div style="padding: 12px 8px 0px 8px; font-size: 11px; color: %s; line-height: 1.6; text-align: center;">需处理的 %d 张已全部列出<br>待审批 %d · 等待中 %d 在对应分段查看</div>' % (
                T['ink4'], len(nos), SEG_COUNTS['待审批'], SEG_COUNTS['等待中'])
    return ('<div style="width: %dpx; flex-shrink: 0; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 16px; box-shadow: %s; display: flex; flex-direction: column; min-height: 0px; overflow: hidden;">'
            '<div style="padding: 13px 14px 11px 14px; border-bottom: 1px solid %s; flex-shrink: 0;">%s</div>'
            '<div style="flex: 1; min-height: 0px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: %s transparent; padding: 6px 8px 10px 8px; display: flex; flex-direction: column; gap: 3px;">%s</div></div>') % (
        w, T['line'], SHADOW_XS, T['line2'], queue_head(active_seg, counts, mine, segments), T['line_strong'], rows_html)


# ---------------------------------------------------------------- 中栏
def _sla_pct(t):
    m = re.match(r'(\d+)h (\d+)m', t.get('sla_left', ''))
    return int((int(m.group(1)) * 60 + int(m.group(2))) * 100 / (24 * 60)) if m else 0


def merge_why(t):
    """合并不可用的原因（R-TK-04、AC-TK-10）；有候选工单时为 None。「更多」菜单的合并项用它悬停说明（D-32 ②：标题区不再放「合并」）。"""
    if merge_candidates(t['no']):
        return None
    return '%s 在 %s 没有其他未关闭的工单，无可合并对象（合并仅限同店铺、同客户）' % (t['customer'], t['store'])


def merge_btn(t, size='sm'):
    """「合并」按钮（R-TK-04）：按 data.merge_candidates 判断；同店铺同客户没有其他未关闭工单时置灰，悬停说明原因。
    D-32 ② 起标题区不放「合并」（只在「更多」菜单里），本函数留给需要单独画按钮的地方。"""
    why = merge_why(t)
    if not why:
        return btn('合并', 'secondary', size, 'merge')
    return btn('合并', 'secondary', size, 'merge', disabled=True, reason=why)


def claim_owner():
    """负责人为空时标题区负责人位置：灰字「未分配」+「认领」按钮（认领不在「更多」菜单里，票 06 ④）。"""
    return row(nowrap('未分配', 12, T['ink4']) + btn('认领', 'accent_outline', 'sm', 'user'), 6)


def conv_head(t, owner_av, tags=None, actions=None, sla_label=None, intent=True, status_html=None):
    """会话标题区（三行，P01–P03 共用）：主题 + 操作 / 编号 · 渠道与店铺 · 负责人 · 状态 · 优先级 | SLA 胶囊 / 意图 · 标签。
    intent=False（第二阶段 I19）：没有 AI 分诊，第三行只有标签；status_html 覆盖状态胶囊（如「转人工 + 人工处理」）。
    负责人为「未分配」时负责人位置换成「未分配 · 认领」。标题区按钮为 内部备注 · 更多；「合并」只在「更多」菜单里（D-32 ②）。"""
    acts = actions if actions is not None else (btn('内部备注', 'secondary', 'sm', 'message') + icon_btn('more', 'secondary', 28))
    r1 = between('<div style="flex: 1; min-width: 0px;">%s</div>' % ellipsis(t['subject'], 17, T['ink'], 600), row(acts, 6))
    lbl = sla_label or ('内部目标' if t.get('sla_kind') else '亚马逊 24h SLA' if t['channel'] == '亚马逊' else 'SLA')
    tg_ = ''.join(pill(x) for x in (t['tags'] if tags is None else tags))
    add = '<div style="font-size: 11px; color: %s; border: 1px dashed %s; border-radius: 6px; padding: 0px 7px; line-height: 18px; white-space: nowrap;">＋ 标签</div>' % (T['ink4'], T['line_strong'])
    if t['sla_level'] == 'none':
        s_ = row(nowrap(lbl, 11, T['ink4']) + sla(t['sla_left'], 'none', 12), 6)
    else:
        s_ = sla_meter(lbl, ('剩 ' + t['sla_left']) if t['sla_left'][0].isdigit() else t['sla_left'], {'danger': 'danger', 'warning': 'warning'}.get(t['sla_level'], 'normal'), _sla_pct(t))
    meta = row(nowrap(t['no'], 12, T['ink4']) + channel(t['channel'], t['site'], t['store']) + divider(True, 12) +
               (claim_owner() if t['owner'] == '未分配' else row(avatar(owner_av, 'grad', 18) + nowrap(t['owner'], 12, T['ink2']), 5)) + divider(True, 12) +
               row((status_html or status_chip(t['status'])) + priority(t['priority']), 4), 8)
    r2 = between(meta, s_, extra='flex-wrap: wrap; row-gap: 6px;')  # 窄画面（状态板）时 SLA 胶囊换到下一行
    r3 = row((cat(t['intent']) + (divider(True, 12) if tg_ else '') if intent else '') + tg_ + add, 6)
    return '<div style="padding: 11px 18px 10px 18px; border-bottom: 1px solid %s; display: flex; flex-direction: column; gap: 6px; flex-shrink: 0; background: #ffffff;">%s%s%s</div>' % (
        T['line2'], r1, r2, r3)


def middle(head, inner, pad='14px 18px', gap=12):
    """中栏处理台：白色圆角面板，标题区白底，内容区浅灰底。"""
    return ('<div style="flex: 1; min-width: 0px; display: flex; flex-direction: column; min-height: 0px; background: #ffffff; border: 1px solid %s; border-radius: 16px; box-shadow: %s; overflow: hidden;">%s'
            '<div style="flex: 1; min-height: 0px; overflow: hidden; padding: %s; display: flex; flex-direction: column; gap: %dpx; background: %s;">%s</div></div>') % (
        T['line'], SHADOW_XS, head, pad, gap, T['subtle'], inner)


def three_col(left, mid, right):
    return '<div style="flex: 1; display: flex; flex-direction: row; gap: 12px; padding: 10px 14px 12px 14px; min-height: 0px;">%s%s%s</div>' % (left, mid, right)


def tg(on, t):
    """toggle 的不换行包装（ui.toggle 的文字在窄处会折行）。"""
    return '<div style="white-space: nowrap; flex-shrink: 0;">%s</div>' % toggle(on, t)


def ai_summary(t, title='对话摘要', meta=None):
    """对话摘要：一行显示，超出省略，右侧「生成时间 · 依据」（R-AI-01）与「展开」。"""
    m = nowrap(meta, 11, T['ink4']) if meta else ''
    return '<div style="display: flex; align-items: center; gap: 10px; background: #ffffff; border: 1px solid %s; border-radius: 12px; padding: 8px 12px; box-shadow: %s; flex-shrink: 0;">%s<div style="flex: 1; min-width: 0px; font-size: 13px; color: %s; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">%s</div>%s%s</div>' % (
        T['line'], SHADOW_XS, ai_badge(title), T['ink2'], t, m, link('展开', 12, 'chev_d'))


def ai_stamp(label_, meta, size=11):
    """AI 产出的小标注（译文、回译等，R-AI-01）：✦ + 名称 + 灰字「生成时间 · 依据」，一行不换行。"""
    return ('<div style="display: inline-flex; align-items: center; gap: 4px; font-size: %dpx; white-space: nowrap; flex-shrink: 0;">'
            '<span style="color: %s; font-weight: 700;">✦</span><span style="color: %s; font-weight: 600;">%s</span><span style="color: %s;">· %s</span></div>') % (
        size, T['accent'], T['ink3'], label_, T['ink4'], meta)


def paras(s, repl=None):
    out = ''
    for p in s.split('\n\n'):
        p = p.replace('\n', '<br>')
        for a, b in (repl or []):
            p = p.replace(a, b)
        out += '<div>%s</div>' % p
    return out


def promise(t):
    """草稿正文里的承诺内容：浅黄底 + 虚线下划线，与「需要审批的内容」卡同色。"""
    return '<span style="background: %s; border-bottom: 1px dashed %s; padding: 0px 1px;">%s</span>' % (T['warn_bg'], T['warn_solid'], t)


EDIT_HINT = '点击正文即可编辑，失焦后重新检查'


def body_box(inner, st='default', gap=6, pad='10px 14px', hint=None, corner='', view=None):
    """草稿正文区。点正文即进入编辑（不再有「修改」按钮）：hint 为右上角淡提示；corner 放右下角（如承诺图例）；
    view 为右上角「并排 / 原文 / 译文」切换（与来信卡同一控件，只读对照，票 20 D-37）。"""
    bd = {'default': T['line'], 'focus': T['accent'], 'readonly': T['line'], 'stale': T['line']}[st]
    bg = T['subtle'] if st in ('readonly', 'stale') else '#ffffff'
    ring = ' box-shadow: 0 0 0 3px rgba(79,70,229,0.14);' if st == 'focus' else ''
    color = T['ink3'] if st == 'stale' else T['ink']
    h = ''
    if hint or view:
        hh = '<div style="display: flex; align-items: center; gap: 4px;">%s%s</div>' % (icon('edit', 12, T['ink4']), hint) if hint else ''
        h = '<div style="position: absolute; top: %dpx; right: %dpx; display: flex; align-items: center; gap: 10px; font-size: 11px; color: %s; white-space: nowrap;">%s%s</div>' % (
            4 if view else 8, 6 if view else 10, T['ink4'], hh, view or '')
    c = '<div style="position: absolute; right: 10px; bottom: 8px;">%s</div>' % corner if corner else ''
    return '<div style="position: relative; border: 1px solid %s; border-radius: 8px; background: %s; padding: %s; font-size: 13px; line-height: 1.6; color: %s; display: flex; flex-direction: column; gap: %dpx; cursor: text;%s">%s%s%s</div>' % (
        bd, bg, pad, color, gap, ring, h, inner, c)


def ver_tabs(items, active, right='', keys=True):
    """草稿版本切换：胶囊分段 + 数字键提示 1/2/3（右端放「换一版」）。items: [(键, 文字, 附加html)]"""
    out = ''
    for key, name, extra in items:
        on = key == active
        out += '<div style="display: flex; align-items: center; gap: 6px; font-size: 12px; font-weight: %d; color: %s; padding: %s; border-radius: 6px; background: %s; border: 1px solid %s;%s white-space: nowrap;">%s%s</div>' % (
            600 if on else 500, T['accent_ink'] if on else T['ink3'], '3px 10px' if on else '4px 10px', '#ffffff' if on else 'transparent',
            T['line'] if on else 'transparent', ' box-shadow: %s;' % SHADOW_XS if on else '', name, extra)
    n = len(items)
    k = ''  # 只有顶部搜索保留快捷键，版本页签不显示按键
    return '<div style="display: flex; align-items: center; justify-content: space-between; gap: 10px;">%s%s</div>' % (
        row('<div style="display: inline-flex; align-items: center; gap: 2px; background: %s; border-radius: 8px; padding: 3px;">%s</div>' % (T['track'], out) + k, 10), right)


AI_ASK_PH = '想让 AI 怎么写（可不填）'
AI_ASK_TIP = '填了出 1 版，不填出 1–3 版；生成的草稿一律待审，审阅后才能发'
HUAN_TIP = '可写一句中文要求，如「语气再软一点」「别承诺到货日期」；不填就直接换一版。带要求出的版本发出时记「修改后」'


def ai_ask(btn_html, value=None, disabled=None, ph=AI_ASK_PH, tip=AI_ASK_TIP, width=None):
    """✦ + 一句可选的中文指令 + 按钮（16-6「让 AI 起草」与「换一版」共用的部件，票 20 D-37）。不填直接点按钮，步数与原来相同。
    width：输入框定宽（版本页签右侧用）；不给时撑满。"""
    st = 'disabled' if disabled else ('focus' if value else 'default')
    inp = '<div style="%s">%s</div>' % ('width: %dpx; flex-shrink: 0;' % width if width else 'flex: 1; min-width: 0px;', input_box(value, ph, st=st, h=28))
    return '<div title="%s" style="display: flex; align-items: center; gap: 6px; min-width: 0px;%s">%s%s%s</div>' % (
        tip, '' if width else ' flex: 1;', '<span style="color: %s; font-weight: 700; font-size: 13px; flex-shrink: 0;">✦</span>' % T['accent'], inp, btn_html)


def huan(value=None, disabled=None, width=236):
    """版本页签右侧：✦ 可选指令 +「换一版」（16-6 订正，票 20）。disabled：置灰原因（悬停说明）。"""
    return ai_ask(btn('换一版', 'ghost', 'sm', 'refresh', disabled=bool(disabled), reason=disabled), value, disabled, '想让 AI 怎么改（可不填）', HUAN_TIP, width)


def ai_reason(t, basis=None):
    """版本页签下的 AI 推荐理由（✦）：一行，写理由与依据。"""
    b = '<span style="color: %s;"> · 依据 %s</span>' % (T['ink4'], basis) if basis else ''
    return '<div style="display: flex; align-items: center; gap: 6px; min-width: 0px; font-size: 12px; color: %s; line-height: 18px;"><span style="color: %s; font-weight: 700; flex-shrink: 0;">✦</span><div style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0px;"><span style="color: %s; font-weight: 600;">推荐理由</span>　%s%s</div></div>' % (
        T['ink2'], T['accent'], T['accent_ink'], t, b)


def todo_mark(t):
    """草稿正文里「会做」的动作声明，对应下方「发出后要做的事」一行（不需审批，票 20 D-37）：浅灰底 + 灰色虚线下划线，悬停联动高亮那一行。"""
    return '<span style="background: %s; border-bottom: 1.5px dashed %s; padding: 0px 1px;">%s</span>' % (T['track'], T['ink4'], t)


def promise_legend(note='悬停联动高亮审批卡', todo=False):
    """承诺高亮图例：与正文承诺内容同样式的小样 + 说明。todo=True 另列「发出后要做的事」的小样（票 20 D-37）。"""
    sw = '<span style="display: inline-block; width: 16px; height: 9px; background: %s; border-bottom: 1.5px dashed %s;"></span>' % (T['warn_bg'], T['warn_solid'])
    n = '<span style="color: %s;"> · %s</span>' % (T['ink4'], note) if note else ''
    if todo:
        sw2 = '<span style="display: inline-block; width: 16px; height: 9px; background: %s; border-bottom: 1.5px dashed %s;"></span>' % (T['track'], T['ink4'])
        return '<div style="display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: %s; white-space: nowrap;">%s需审批%s发出后要做%s</div>' % (
            T['ink3'], sw, '<span style="width: 4px;"></span>' + sw2, n)
    return '<div style="display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: %s; white-space: nowrap;">%s承诺内容 · 需审批%s</div>' % (T['ink3'], sw, n)


AUTO_NEXT = '提交后自动打开下一张 · 可在个人设置关闭'
SUBMIT_NOTE = '5 秒内可撤销 · 随后自动打开下一张'


def act_foot(primary, handoff=True, extra='', right=None, note=AUTO_NEXT):
    """草稿底栏：主按钮 · 转人工 · 其他 | 自动下一张说明 · 拒绝草稿。"""
    left = primary
    if handoff:
        left += handoff if isinstance(handoff, str) else btn('转人工', 'secondary', 'md', 'handoff')
    left += extra
    r = (nowrap(note, 11, T['ink4']) if note else '') + (btn('拒绝草稿', 'ghost', 'md', 'x_c') if right is None else right)
    return draft_foot(left, row(r, 8))


def draft_toolbar(lang, cn_on=False, media=True, hint=None, lib=False, cn_label='用中文修改', lang_label=True):
    """lang_label=False：不写「回复语言」字样（P02 工具行多了「素材库」，与 PRD P02 写法一致）。"""
    p = (nowrap('回复语言', 12, T['ink3']) if lang_label else '') + select_box(lang, width='104px', h=28) + tg(cn_on, cn_label) + divider(True, 16)
    why = '亚马逊站内信不支持图片和链接'
    p += btn('插入图片', 'secondary', 'sm', 'image', disabled=not media, reason=why) + btn('插入链接', 'secondary', 'sm', 'link', disabled=not media, reason=why)
    if lib:
        p += btn('素材库', 'secondary', 'sm', 'book')
    if hint:
        p += row(icon('info', 13, T['ink4']) + nowrap(hint, 11, T['ink3']), 4)
    return row(p, 8)


def ev_chip(t, ic, kind='kb', on=False, tip=None):
    """依据芯片（票 20）：知识依据中性灰（muted），订单与物流等事实依据用信息色（info，16-10，放在知识前）；
    on=True 为悬停态（强调色 + 描边），此时正文里引用它的句子（cite）与右栏订单卡对应行同时高亮；tip 为悬停说明（来源与读取时刻）。"""
    tone = 'accent' if on else ('info' if kind == 'fact' else 'muted')
    c = chip(t, tone, 11, ic)
    ring = ' box-shadow: 0 0 0 1px %s;' % T['accent'] if on else ''
    return '<span%s style="display: inline-flex; border-radius: 6px;%s">%s</span>' % (' title="%s"' % tip if tip else '', ring, c)


def evidence(items, right='', facts=None, hover=None):
    """依据行：事实依据芯片（订单、物流，facts）在前，知识依据（items）在后；右侧可放图例等。
    facts: [(文字, 图标, 悬停说明, 正文引用句)]；hover：悬停中的事实芯片下标（画面演示联动高亮）。"""
    fs = ''.join(ev_chip(f[0], f[1], 'fact', i == hover, f[2]) for i, f in enumerate(facts or []))
    left = row(nowrap('依据', 12, T['ink4']) + fs + ''.join(chip(t, 'muted', 11, ic) for t, ic in items), 6, wrap=True, extra='row-gap: 4px;')
    return between(left, right) if right else left


def cite(t):
    """正文里被依据芯片引用的句子，悬停芯片时高亮（强调浅底 + 强调色下划线，16-10）。"""
    return '<span style="background: %s; border-bottom: 1.5px solid %s; padding: 0px 1px;">%s</span>' % (T['accent_bg'], T['accent'], t)


NO_BASIS_WHY = '这句写的是事实，但在订单、物流与知识里找不到依据'


def no_basis(t, why=NO_BASIS_WHY):
    """没有依据支撑的事实性句子：危险色点状下划线 + 句尾「无依据」小标，悬停说明（回复检查「事实有来源」未通过时标出）。"""
    return '<span title="%s" style="border-bottom: 1.5px dotted %s; padding: 0px 1px;">%s</span> %s' % (
        why, T['bad_solid'], t, '<span style="display: inline-flex; vertical-align: 1px;">%s</span>' % chip('无依据', 'danger', 10, 'alert'))


def check_row(passed=5, total=5):
    """回复检查（折叠）：图标 + 通过数 + 展开箭头。放在草稿卡头部右侧。"""
    ok = passed == total
    c = T['ok'] if ok else T['bad']
    return row(icon('check_c' if ok else 'x_c', 15, T['ok_solid'] if ok else T['bad_solid'], 2) +
               nowrap('回复检查 %d / %d 通过' % (passed, total), 12, c, 600) + icon('chev_d', 13, T['ink4']), 5)


def kvline(k, v, kw=36):
    return '<div style="display: flex; gap: 8px; align-items: baseline; min-width: 0px;"><div style="width: %dpx; flex-shrink: 0; font-size: 12px; color: %s; white-space: nowrap;">%s</div><div style="font-size: 13px; color: %s; line-height: 1.5; min-width: 0px;">%s</div></div>' % (
        kw, T['ink3'], k, T['ink'], v)


def approval_needed(rows, note, approver='客服主管', limit='4 小时', compact=False, edit=False, late=None):
    """需要审批的内容（警示浅底卡）。rows: 每项为 (键, 值) 或 [(键, 值), (键, 值)]（同一行并排）。compact：P01 一屏放下用的收紧内边距。
    edit=True 时标题行带「修改审批项」：打开已预填这些审批项的人工提交审批面板（I20），用于增删审批项（票 20 D-37）。
    late=(SLA 截止时刻, 悬停说明)：SLA 剩余短于「审批剩余时限 + 动作预计执行时长」时，截止时刻旁标「赶不上 SLA」并写出 SLA 截止（R-SL-05，D-38）。"""
    body = ''
    for r in rows:
        if isinstance(r, list):
            body += '<div style="display: flex; gap: 28px;">%s</div>' % ''.join(kvline(k, v) for k, v in r)
        else:
            body += kvline(*r)
    ico = '<div style="width: 22px; height: 22px; border-radius: 999px; background: #f6e3c6; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">%s</div>' % icon('approve', 12, T['warn'], 2)
    flag = '<div style="font-size: 11px; font-weight: 600; color: %s; background: #f6e3c6; border-radius: 6px; padding: 1px 7px; white-space: nowrap;">审批人 %s · %s</div>' % (
        T['warn'], approver, limit if ('前' in limit or '时限' in limit) else '时限 ' + limit)
    ed = '<span title="打开人工提交审批面板（I20），已预填这些审批项，可增删后提交">%s</span>' % link('修改审批项', 12, 'edit') if edit else ''
    if late:
        flag = row(flag + late_chip(*late), 4)
    head = between(row(ico + text('需要审批的内容', 13, T['ink'], 600), 8), row(ed + flag, 10))
    return '<div style="background: #fcf5eb; border: 1px solid %s; border-radius: 12px; padding: %s; display: flex; flex-direction: column; gap: %dpx;">%s%s%s</div>' % (
        T['warn_line'], '5px 13px' if compact else '8px 13px', 3 if compact else 5, head, col(body, 3 if compact else 4), muted(note, 12))


def late_chip(due, why):
    """「赶不上 SLA」标记（R-SL-05，D-38）：紧挨审批截止时刻，写出 SLA 截止；悬停写算法。"""
    return '<span title="%s" style="display: inline-flex;">%s</span>' % (why, chip('赶不上 SLA · %s 截止' % due, 'danger', 11, 'clock'))


def progress_opt(on=True, st=None, size=12):
    """主按钮旁的「同时发出进展回复」（R-SL-05，D-38）：提交审批时命中「赶不上 SLA」才出现，默认勾选；✦ 已按 K24 模板起草，
    点「查看」看全文与中文对照、可改；勾选时进展回复与审批一起提交，5 秒撤销窗口同样管它。st='open'：「查看」已展开（I27 ①）。"""
    tip = '✦ 已按模板「%s」起草：不含承诺、金额与具体时刻；点「查看」看全文与中文对照，可改。勾选时随审批一起提交，撤销窗口结束后发出，回复类型「进展回复」，结束这封来信的 SLA 计时' % SARAH_PROGRESS['template']
    look = '<span style="display: inline-flex; align-items: center; gap: 2px; font-size: %dpx; font-weight: 500; color: %s; white-space: nowrap;%s"><span style="font-weight: 700;">✦</span>查看</span>' % (
        size, T['accent'], ' text-decoration: underline;' if st == 'open' else '')
    box = checkbox('<span style="font-size: %dpx; white-space: nowrap;">同时发出进展回复</span>' % size, on).replace('gap: 8px', 'gap: 6px', 1)
    return '<div title="%s" style="display: inline-flex; align-items: center; gap: 8px; height: 32px; box-sizing: border-box; padding: 0px 10px; background: #ffffff; border: 1px solid %s; border-radius: 8px; flex-shrink: 0;">%s%s</div>' % (
        tip, T['line'], box, look)


def todo_after(rows, note=None, hl=False):
    """「发出后 · 不需审批」一组（紧挨审批块，票 20 D-37）：草稿正文里「会做」的、不需审批的事，每行写清谁做（系统或某位成员）与何时。
    要人去做的事（查件等）在回复发出时生成人工操作清单，指派给发送人（R-AP-04）；系统在发出时自动执行的（转售后确认、转销售）只写「发出时 · 系统…」。
    rows: [(动作, 内容)]；note：悬停说明（工单状态怎么走等）；hl=True 为悬停正文那句时的联动高亮态。"""
    ico = '<div style="width: 20px; height: 20px; border-radius: 999px; background: %s; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">%s</div>' % (
        T['track'], icon('check', 11, T['ink3'], 2))
    title = row(ico + nowrap('发出后', 13, T['ink'], 600) + nowrap('· 不需审批', 12, T['ink4']), 6)
    items = ''.join(row(nowrap(k, 13, T['ink'], 600) + ellipsis(v, 13, T['ink2']), 8) for k, v in rows)
    ring = ' box-shadow: 0 0 0 2px %s;' % T['accent_line'] if hl else ''
    return '<div%s style="background: %s; border: 1px solid %s; border-radius: 12px; padding: 5px 13px; display: flex; align-items: flex-start; gap: 12px;%s">%s<div style="width: 1px; align-self: stretch; background: %s;"></div>%s</div>' % (
        ' title="%s"' % note if note else '', T['subtle'], T['line'], ring, '<div style="padding-top: 1px;">%s</div>' % title, T['line'], col(items, 3, 'flex: 1; min-width: 0px; padding-top: 1px;'))


def draft_rtype(value='结论性回复', width=120):
    """草稿卡工具行右端的「回复类型」下拉（R-TK-03：随草稿给出，坐席发送前可改，D-27）。工具行多了「素材库」时传窄一些的宽度。"""
    return row(nowrap('回复类型', 12, T['ink3']) + select_box(value, width='%dpx' % width, h=28), 6)


def draft_foot(left, right=''):
    return '<div style="display: flex; align-items: center; gap: 8px; padding-top: 10px; border-top: 1px solid %s;">%s<div style="flex: 1;"></div>%s</div>' % (T['line2'], left, right)


# ---------------------------------------------------------------- 人工回复：回复类型（R-TK-03，D-25）
REPLY_TYPES = ('排查步骤', '索要信息', '进展回复', '结论性回复')
# 每种回复类型对重复联系计数的影响（R-TK-03：只有结论性回复之后的再来信才计重复联系）
REPLY_TYPE_NOTE = {
    '排查步骤': '客户按步骤反馈结果，不计重复联系',
    '索要信息': '客户按要求补充信息，不计重复联系',
    '进展回复': '不含方案与承诺，客户再来信不计重复联系',
    '结论性回复': '给出方案、承诺或拒绝；客户再来信计重复联系',
}


def reply_type_row(value='结论性回复', note=None, right=''):
    """回复框下方的「回复类型」下拉（坐席发送时选择，默认结论性回复）+ 一句说明；right 放发送渠道说明。"""
    n = REPLY_TYPE_NOTE[value] if note is None else note
    left = row(nowrap('回复类型', 12, T['ink3']) + select_box(value, width='116px', h=28) +
               (row(icon('info', 13, T['ink4']) + nowrap(n, 11, T['ink3']), 4) if n else ''), 8)
    return between(left, right)


def reply_type_menu(value='结论性回复', width=320):
    """回复类型下拉展开：四个选项，每项一句对重复联系计数的影响，当前项打勾（样式同 ui.menu）。"""
    out = ''
    for t in REPLY_TYPES:
        on = t == value
        out += '<div style="display: flex; align-items: flex-start; gap: 8px; padding: 6px 10px; border-radius: 6px; background: %s;">%s%s</div>' % (
            T['accent_bg'] if on else 'transparent', '<div style="width: 15px; flex-shrink: 0; padding-top: 2px;">%s</div>' % (icon('check', 15, T['accent_ink'], 2) if on else ''),
            col(nowrap(t, 13, T['accent_ink'] if on else T['ink'], 600) + nowrap(REPLY_TYPE_NOTE[t], 11, T['ink3']), 1))
    return '<div style="width: %dpx; box-sizing: border-box; background: %s; border: 1px solid %s; border-radius: 12px; box-shadow: %s; padding: 5px;">%s</div>' % (
        width, T['surface'], T['line'], SHADOW_MD, out)


def draft_card(meta, tabs_html, toolbar, body, evid='', check='', approval='', foot='', top='', gap=8, head_right=''):
    """AI 草稿卡（动作壳）：顶部渐变细条 → 头部（AI 徽标 · 生成时间 · 置信度 | 回复检查）→ 版本 → 工具行 → 正文 → 依据 → 审批项 → 底栏按钮。"""
    head = '<div style="padding: 7px 14px 6px 14px; background: linear-gradient(180deg, %s, #ffffff); display: flex; align-items: center; justify-content: space-between; gap: 10px;">%s%s</div>' % (
        T['accent_bg'], row(ai_badge('AI 回复草稿') + nowrap(meta, 12, T['ink3']), 8), head_right or check)
    inner = '<div style="padding: 2px 14px 12px 14px; display: flex; flex-direction: column; gap: %dpx;">%s%s%s%s%s%s</div>' % (gap, top, tabs_html, toolbar, body, evid, approval)
    f = ''
    if foot:
        f = '<div style="padding: 6px 14px; background: %s; border-top: 1px solid %s;">%s</div>' % (
            T['subtle'], T['line2'], foot.replace('padding-top: 10px; border-top: 1px solid %s;' % T['line2'], '', 1))
    return '<div style="position: relative; background: #ffffff; border: 1px solid %s; border-radius: 16px; box-shadow: %s; overflow: hidden; display: flex; flex-direction: column; flex-shrink: 0;"><div style="height: 2.5px; background: %s; flex-shrink: 0;"></div>%s%s%s</div>' % (
        T['accent_line'], SHADOW_CARD, GRAD, head, inner, f)


def attach_tile(name, kind, note):
    """来信附件一块：缩略图标（照片 / 视频 / 文件）+ 文件名 + 类型与说明；点开预览，可下载。"""
    ic = {'照片': 'image'}.get(kind.split(' ')[0], 'eye' if kind.startswith('视频') else 'file')
    thumb = '<div style="width: 32px; height: 26px; border-radius: 6px; background: %s; border: 1px solid %s; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">%s</div>' % (
        T['subtle'], T['line'], icon(ic, 14, T['ink3']))
    return '<div style="display: inline-flex; align-items: center; gap: 8px; border: 1px solid %s; background: #ffffff; border-radius: 8px; padding: 4px 10px 4px 4px; min-width: 0px;">%s%s</div>' % (
        T['line'], thumb, col(nowrap(name, 12, T['ink'], 600) + nowrap('%s · %s' % (kind, note) if note else kind, 11, T['ink3']), 0))


def attach_strip(items):
    """来信附件条（放在来信正文下方）：items [(文件名, 类型, 说明)]。"""
    return '<div style="display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px;">%s</div>' % ''.join(attach_tile(*a) for a in items)


def customer_msg(name, meta, body, av, toggle_html=None, kind='in', extra='', attachments=None):
    """来信卡。attachments：[(文件名, 类型, 说明)]，在正文下方显示附件条（来信附件，D-25）。"""
    ex = (spacer() + toggle_html) if toggle_html else ''
    if not av:  # 客户头像：灰色渐变 + 姓名首字母（内部成员用品牌渐变）
        av = avatar(''.join(w[0] for w in name.split()[:2]).upper(), 'customer', 28)
    if attachments:
        body = body + attach_strip(attachments)
    return message(name, meta, body, kind, av, extra + ex)


# ---------------------------------------------------------------- 工单「更多」菜单（票 06 ④：按角色写全，收件箱与 P05 共用一处定义）
MERGE_NONE = '没有可合并的工单'


def more_menu(role='坐席', disabled=None, width=208, active=None, faq=None):
    """工单「更多」菜单。坐席：转人工 · 转客服主管 · 标记解决 · 合并 · 关闭工单；客服主管另加 改派 · 调整优先级 · 强制接手。
    disabled：{菜单项: 悬停原因}，置灰并悬停说明（如合并「没有可合并的工单 · …」、强制接手「没有其他人在编辑」）。「认领」不在菜单里。
    active：子菜单展开中的项（如「改派」，D-32 ⑦），浅底高亮带右箭头。
    faq：已解决、已关闭的工单另有「标记为 FAQ 候选」（19-9，K29 ⑤）；传 'hover' 时该项为鼠标所在。"""
    d = disabled or {}
    it = lambda t, ic: (t, ic, 'muted', d[t]) if t in d else (t, ic, 'active' if t == active else None)
    items = [it('转人工', 'handoff'), it('转客服主管', 'user'), it('标记解决', 'check_c'), it('合并', 'merge'), '-', it('关闭工单', 'x_c')]
    if faq:
        items += ['-', ('标记为 FAQ 候选', 'book', 'hover' if faq == 'hover' else None)]
    if role == '客服主管':
        items += ['-', it('改派', 'users'), it('调整优先级', 'sort'), it('强制接手', 'lock')]
    return menu(items, width)


def reassign_submenu(store, people, width=264):
    """「更多 → 改派」展开的子菜单（D-32 ⑦）：每人一行「姓名（角色）」，右侧当前未结工单数；点了即改派，给 5 秒撤销。
    people：[(姓名（角色）, 未结工单数)]，只列店铺范围包含该店铺的在职坐席与客服主管，不含现负责人；底部灰字说明范围。"""
    rows_ = ''.join('<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 7px 10px; border-radius: 6px; font-size: 13px; color: %s;%s">%s%s</div>' % (
        T['ink2'], ' background: %s;' % T['subtle'] if i == 0 else '', nowrap(p, 13, T['ink2']), nowrap('%d 张未结' % n, 12, T['ink4']))
        for i, (p, n) in enumerate(people))
    foot = '<div style="height: 1px; background: %s; margin: 4px 0px;"></div><div style="padding: 4px 10px 5px 10px; font-size: 11px; line-height: 1.5; color: %s;">只列店铺范围包含 %s 的在职坐席与客服主管</div>' % (
        T['line2'], T['ink4'], store)
    return '<div style="width: %dpx; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 12px; box-shadow: %s; padding: 5px;">%s%s</div>' % (
        width, T['line'], SHADOW_MD, rows_, foot)


# ---------------------------------------------------------------- 右栏
def rsec(title, body, extra='', last=False, gap=10, collapsed=False, ai=False):
    """右栏分区：圆角卡片，标题 + 右侧补充 + 折叠箭头；collapsed=True 只显示标题行。"""
    t = row((ai_badge('', 11).replace('✦ ', '✦') if ai else '') + text(title, 13, T['ink'], 600), 6)
    head = '<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 12px;">%s%s</div>' % (
        t, row(extra + icon('chev_r' if collapsed else 'chev_d', 14, T['ink4']), 8))
    b = '' if collapsed else '<div style="padding: 0px 12px 12px 12px; display: flex; flex-direction: column; gap: %dpx;">%s</div>' % (gap, body)
    return '<div style="border: 1px solid %s; border-radius: 12px; background: #ffffff; flex-shrink: 0;">%s%s</div>' % (T['line'], head, b)


def right_column(inner, w=332, title='工单上下文'):
    head = '<div style="padding: 12px 14px 10px 14px; border-bottom: 1px solid %s; display: flex; align-items: center; justify-content: space-between; flex-shrink: 0;">%s%s</div>' % (
        T['line2'], text(title, 14, T['ink'], 600), icon_btn('panel', size=26))
    return '<div style="width: %dpx; flex-shrink: 0; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 16px; box-shadow: %s; display: flex; flex-direction: column; min-height: 0px; overflow: hidden;">%s<div style="flex: 1; min-height: 0px; overflow: hidden; padding: 12px; display: flex; flex-direction: column; gap: 10px;">%s</div></div>' % (
        w, T['line'], SHADOW_XS, head, inner)


def ai_note(t):
    return '<div style="background: %s; border-radius: 8px; padding: 8px 10px; font-size: 12px; color: %s; line-height: 1.6;">%s</div>' % (T['accent_bg'], T['ink2'], t)


def ai_row(k, v, sub_=None, tone=None):
    """AI 分析卡的一行：左侧标签定宽，值左对齐；sub_ 为值下方的灰色补充（原文片段、命中来源）。"""
    c = {'danger': T['bad'], 'muted': T['ink4']}.get(tone, T['ink'])
    s_ = '<div style="font-size: 11px; color: %s; line-height: 1.45; font-weight: 400;">%s</div>' % (T['ink3'], sub_) if sub_ else ''
    return ('<div style="display: flex; gap: 10px; align-items: baseline; font-size: 12px; line-height: 1.5;"><div style="width: 60px; flex-shrink: 0; color: %s; white-space: nowrap;">%s</div>'
            '<div style="flex: 1; min-width: 0px; color: %s; font-weight: 600;">%s%s</div></div>') % (T['ink3'], k, c, v, s_)


def ai_analysis(no, last=True, collapsed=False):
    """✦ AI 分析卡（P01–P03 右栏通用，放在「工单信息」之后，16-9）：意图结论与依据原文（带「改」，坐席纠正意图，票 20 D-37）、次意图、情绪与语言、
    风险信号与原文片段、紧急度（含截止日期与原文）、发送方式判定理由；标题右侧「生成时刻 · 依据」（R-AI-01）。数据取 data.AI_ANALYSIS。"""
    a = AI_ANALYSIS[no]
    rk, snip, src = a['risk']
    if rk == '未命中':
        risk = ai_row('风险信号', '未命中<span style="font-weight: 400; color: %s;"> · %s</span>' % (T['ink4'], src), tone='muted')
    else:
        risk = ai_row('风险信号', rk, '「%s」· %s' % (snip, src), 'danger')
    lvl, due, quote = a['urgency']
    urg = ai_row('紧急度', '%s · %s' % (lvl, due), '「%s」' % quote if quote else None, None if quote else 'muted')
    sec = a['secondary']
    fix = '<span style="margin-left: 6px; font-weight: 500;">%s</span>' % link('改', 12, 'edit')
    intent_v = row(nowrap(TK[no]['intent'], 12, T['ink'], 600) + fix, 0) if not a.get('intent_fixed') else a['intent_fixed']
    body = col(ai_row('意图', intent_v, a['intent']) +
               ai_row('次意图', sec, tone='muted' if sec == '无' else None) +
               ai_row('情绪 · 语言', row(sentiment(a['sentiment']) + nowrap('· ' + a['lang'], 12, T['ink'], 600), 4)) + risk + urg, 4)
    mode, why = a['send']
    send = ('<div style="border-top: 1px solid %s; padding-top: 8px; display: flex; flex-direction: column; gap: 2px;"><div style="font-size: 12px; font-weight: 600; color: %s;">发送方式 · %s</div>'
            '<div style="font-size: 12px; color: %s; line-height: 1.5;">%s</div></div>') % (T['line2'], T['ink2'], mode, T['ink3'], why)
    return rsec('AI 分析', body + send, last=last, ai=True, gap=6, collapsed=collapsed, extra=nowrap(a['meta'], 11, T['ink4']))


# ---------------------------------------------------------------- 拒绝与转人工的原因（票 16 的 16-11、票 19 的 19-5、19-6；一次点选记下）
REJECT_REASONS = [('知识错误', '记入知识缺口（R-KB-04）'), ('政策不符', '草稿给的方案或承诺超出政策'), ('语气不当', None), ('信息不全', '漏答或缺少客户要的信息'), ('其他', '点选后填写说明')]
HANDOFF_REASONS = [('AI 知识不足', '记入知识缺口（R-KB-04）'), ('方案不符政策', None), ('客户情况需人工跟进', None), ('其他', '点选后填写说明（必填）')]


def reason_menu(title, items, head='', foot='', width=300, active=None, other=None):
    """原因菜单（按钮上方弹出的小面板，样式同下拉菜单）：每项一行「原因 + 灰色说明」，点选即提交（「其他」展开说明输入框）。
    head：菜单顶部的附加控件（如转人工的接手人）；active：高亮项（悬停或已选）；other：「其他」展开后的说明框 HTML。"""
    out = ''
    for n, d in items:
        on = n == active
        out += ('<div style="display: flex; flex-direction: column; gap: 1px; padding: 6px 10px; border-radius: 6px; background: %s;">%s%s</div>') % (
            T['subtle'] if on else 'transparent', nowrap(n, 13, T['ink'], 600 if on else 500), nowrap(d, 11, T['ink4']) if d else '')
        if n == '其他' and other:
            out += '<div style="padding: 2px 10px 6px 10px;">%s</div>' % other
    t = '<div style="padding: 6px 10px 4px 10px; font-size: 12px; font-weight: 600; color: %s;">%s</div>' % (T['ink3'], title)
    h = '<div style="padding: 2px 10px 6px 10px;">%s</div>' % head if head else ''
    f = '<div style="height: 1px; background: %s; margin: 4px 0px;"></div><div style="padding: 4px 10px 5px 10px; font-size: 11px; line-height: 1.5; color: %s;">%s</div>' % (
        T['line2'], T['ink4'], foot) if foot else ''
    return '<div style="width: %dpx; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 12px; box-shadow: %s; padding: 5px;">%s%s%s%s</div>' % (
        width, T['line'], SHADOW_MD, t, h, out, f)


def reject_menu(active=None, other=None):
    return reason_menu('拒绝草稿 · 选原因', REJECT_REASONS, foot='点选即拒绝本封来信的全部草稿，回复框转为手写；原因计入报表「拒绝与转人工原因」', active=active, other=other)


def handoff_menu(active=None, other=None, taker='我自己（李婷）'):
    head = row(nowrap('接手人', 12, T['ink3']) + select_box(taker, width='176px', h=28) + nowrap('可选', 11, T['ink4']), 8)
    return reason_menu('转人工 · 选原因', HANDOFF_REASONS, head=head, foot='点选即转人工，草稿留作参考；原因计入报表「拒绝与转人工原因」', active=active, other=other)


def check_list(items):
    """回复检查逐项：通过绿勾 / 未通过红叉 + 名称 + 说明。items: [(名称, 说明, 是否通过)]"""
    out = ''
    for n, d, ok in items:
        out += '<div style="display: flex; gap: 8px; align-items: flex-start;">%s<div style="display: flex; flex-direction: column; gap: 1px; min-width: 0px;"><div style="font-size: 12px; font-weight: 600; color: %s;">%s</div><div style="font-size: 12px; color: %s; line-height: 1.45;">%s</div></div></div>' % (
            icon('check_c' if ok else 'x_c', 15, T['ok_solid'] if ok else T['bad_solid'], 2), T['ink'] if ok else T['bad'], n, T['ink3'], d)
    return col(out, 8)


def vsteps(steps):
    """纵向步骤（排查树路径等）。steps: [(文字, 'done'|'current'|'todo')]"""
    out = ''
    n = len(steps)
    for i, (t, st) in enumerate(steps):
        if st == 'done':
            dot = '<div style="width: 18px; height: 18px; border-radius: 999px; background: %s; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">%s</div>' % (T['ok_solid'], icon('check', 11, '#ffffff', 3))
            c, w = T['ink2'], 500
        elif st == 'current':
            dot = '<div style="width: 18px; height: 18px; box-sizing: border-box; border-radius: 999px; background: %s; color: #ffffff; font-size: 11px; font-weight: 700; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">%d</div>' % (T['accent'], i + 1)
            c, w = T['accent_ink'], 700
        else:
            dot = '<div style="width: 18px; height: 18px; box-sizing: border-box; border-radius: 999px; background: #ffffff; border: 1.5px solid %s; color: %s; font-size: 11px; font-weight: 700; display: flex; align-items: center; justify-content: center; flex-shrink: 0;">%d</div>' % (T['line_strong'], T['ink4'], i + 1)
            c, w = T['ink3'], 500
        ln = '<div style="position: absolute; left: 8px; top: 20px; bottom: -8px; width: 2px; background: %s;"></div>' % T['line'] if i < n - 1 else ''
        out += '<div style="position: relative; display: flex; gap: 10px; align-items: flex-start; padding-bottom: %dpx;">%s%s<div style="font-size: 12px; font-weight: %d; color: %s; line-height: 18px;">%s</div></div>' % (
            0 if i == n - 1 else 10, ln, dot, w, c, t)
    return '<div style="display: flex; flex-direction: column;">%s</div>' % out


def scaled(inner, w=1440, h=900, s=0.5):
    """整页缩小放进状态板（与 build_ds.py 相同）。"""
    return '<div style="width: %dpx; height: %dpx; overflow: hidden; position: relative;"><div style="position: absolute; left: 0px; top: 0px; width: %dpx; height: %dpx; transform: scale(%s); transform-origin: 0px 0px;">%s</div></div>' % (
        int(w * s), int(h * s), w, h, s, inner)


# ---------------------------------------------------------------- P01 Sarah 专用块（状态板复用）
SARAH_T = TK['T-20260910-0192']
SARAH_VERSIONS = [('A', 'A 先补发', ai_badge('推荐', 11)), ('B', 'B 先查件再定', ''), ('C', 'C 部分退款', '')]
SARAH_PROMISE = 'a replacement ships Friday, Sep 11 via UPS Next Day Air at no cost to you and arrives Monday, Sep 14'


# P01 草稿头部：推荐理由与依据（data.DRAFT_AI；置信度不在界面显示，票 20）
SARAH_AI = DRAFT_AI['T-20260910-0192']
SARAH_REASON = SARAH_AI['reason']
SARAH_REASON_BASIS = SARAH_AI['basis']
SARAH_FACTS = SARAH_AI['facts']
SARAH_KB = SARAH_AI['knowledge']


SARAH_TRACE = "We're also opening a trace with UPS on the original package"  # A 版「会做」的动作声明，对应「发出后要做的事 · 查件」（票 20 D-37）
SARAH_TRACE_ROW = ('查件', 'UPS %s · 李婷 · 发出后 1 个工作日内 · 回填查件号' % ORDERS['113-4567890-1234567']['tracking'])
SARAH_TRACE_NOTE = '回复发出时生成人工操作清单，指派给发送人。A 版是结论性回复，工单照常流转；查件挂在关联售后单上，结果记到售后单的索赔'


def sarah_todo(hl=False):
    return todo_after([SARAH_TRACE_ROW], SARAH_TRACE_NOTE, hl)


def text_view(active='原文'):
    """来信卡与草稿正文共用的「并排 / 原文 / 译文」切换（票 20 D-37）。"""
    return seg(['并排', '原文', '译文'], active, 'sm')


def sarah_body(hint=EDIT_HINT, legend=False, compact=False, hover=None, view=None):
    """legend=True：右下角放承诺图例（与依据行同一视线；依据徽标占满一行，图例放正文角上不另起一行）。
    compact=True：段距与上下内边距收紧（P01 草稿卡要在 900 高度内放下）。
    hover：悬停中的事实依据芯片下标（SARAH_FACTS），正文里引用它的句子高亮（16-10）。"""
    repl = [(SARAH_PROMISE, promise(SARAH_PROMISE)), (SARAH_TRACE, todo_mark(SARAH_TRACE))]
    if hover is not None:
        repl.insert(0, (SARAH_FACTS[hover][3], cite(SARAH_FACTS[hover][3])))
    return body_box(paras(DRAFTS['sarah_A'], repl), gap=2 if compact else 5, pad='6px 14px' if compact else '10px 14px',
                    hint=hint, corner=promise_legend('悬停联动高亮下方', todo=True) if legend else '', view=view)


def sarah_approval(compact=False, late=True):
    """late=True：Sarah 剩 5h 40m，短于 4 小时审批加积加补发 4 个工作小时，审批卡标「赶不上 SLA · 16:00 截止」（R-SL-05，D-38）。"""
    return approval_needed([
        ('动作', '易仓创建售后出库单：易仓 US · V2 黑色 ×1 · UPS Next Day Air'),
        [('报备', '快递费用 <span style="font-weight: 700;">%s</span>' % money(ORDERS['113-4567890-1234567']['resend_freight'])), ('责任', '物流问题（规则：轨迹停滞满 5 天或超预计送达）')],
    ], '提交后会同时创建售后单。批准后经积加创建易仓出库单，积加回传已推送易仓且未缺货后自动发出这封回复。', approver='客服主管 周敏', limit='%s 前（4 小时）' % P2_SUBMIT['deadline'], compact=compact, edit=True,
        late=(SARAH_PROGRESS['sla_due'], SARAH_PROGRESS['late_why']) if late else None)


def sarah_msg(toggle_on='原文'):
    toggle_on = '译文' if toggle_on == '中文译文' else toggle_on
    return customer_msg('Sarah Mitchell', '亚马逊买家消息 · 09-10 16:00', MSG_IN['sarah_en'] if toggle_on == '原文' else MSG_IN['sarah_zh'],
                        '', text_view(toggle_on))


def olivia_tabs(active='A', right=None):
    items = [(k, n, ai_badge('推荐', 11) if k == 'A' else '') for k, n in OLIVIA_VERSIONS]
    return ver_tabs(items, active, huan() if right is None else right)


def sarah_huan(value=None, disabled=None):
    return huan(value, disabled)
