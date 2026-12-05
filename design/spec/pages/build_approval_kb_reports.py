# -*- coding: utf-8 -*-
"""P15 Actions（审批）· P16 KnowledgeBase（知识库）· P17 Reports（报表）。"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui import *
from data import *
from common import *
from as_common import settle_progress

AP = {a['no']: a for a in APPROVALS}


# ================================================================ P15 审批（周敏）
def kl(k, v, kw=56):
    return '<div style="display: flex; gap: 12px; align-items: baseline; min-width: 0px;"><div style="width: %dpx; flex-shrink: 0; font-size: 12px; color: %s; white-space: nowrap;">%s</div><div style="flex: 1; min-width: 0px; font-size: 13px; color: %s; line-height: 1.55;">%s</div></div>' % (
        kw, T['ink3'], k, T['ink'], v)


def ap_meta(a, by_time=True):
    ch = channel('亚马逊' if a['store'].startswith('Forcome') else 'Shopify', a['site'], a['store'])
    refs = nowrap(a['ticket'], 12, T['accent'], 600) + (nowrap(a['aftersales'], 12, T['accent'], 600) if a['aftersales'] else '')
    return row(nowrap(a['customer'], 13, T['ink'], 600) + ch + divider(True, 12) + nowrap('发起人 %s %s' % (a['by'], a['at']), 12, T['ink3']) +
               divider(True, 12) + nowrap('关联', 12, T['ink3']) + refs, 8, wrap=True, extra='row-gap: 4px;')


def left_level_of(left_text):
    """倒计时颜色：剩余 > 1 小时灰、≤ 1 小时黄、已超时红。"""
    if left_text.startswith('已超时'):
        return 'danger'
    t = left_text.replace('剩 ', '')
    return 'normal' if 'h' in t else 'warning'


def ap_right(a, st=None, left_level=None, left_text=None):
    """卡片右上：状态（「待我审批」页签内不显示）+ 倒计时 + 截止时刻。"""
    lt = left_text or ('剩 ' + a['left'])
    return row((state(st) if st else '') + sla(lt, left_level or left_level_of(lt)) + nowrap('截止 ' + a['deadline'], 12, T['ink3']), 8)


# 每张审批单涉及的金额（报备与动作是同一笔钱时只算一次）：取 APPROVALS 里报备项的金额，无报备的不涉及金额
AP_AMOUNT = {a['no']: (a['filings'][0][1] if a['filings'] else None) for a in APPROVALS}


def amt_inline(no):
    v = AP_AMOUNT.get(no)
    return row(nowrap('本单涉及', 12, T['ink4']) + (nowrap(v, 14, T['ink'], 700) if v else nowrap('不涉及金额', 12, T['ink4'])), 6, 'baseline')


def lock_chip(t='你正在处理 · 其他审批人只读'):
    return chip(t, 'muted', 11, 'lock')


def amt_block(no, align='right'):
    v = AP_AMOUNT.get(no)
    val = nowrap(v, 14, T['ink'], 700) if v else nowrap('不涉及金额', 12, T['ink4'])
    return '<div style="display: flex; flex-direction: column; align-items: %s; gap: 0px; flex-shrink: 0;">%s%s</div>' % (
        'flex-end' if align == 'right' else 'flex-start', nowrap('本单涉及', 11, T['ink4']), val)


def lock_line(t, sub, mine=True):
    """处理锁（R-AP-03）：审批单被打开即加锁，其他审批人只读。"""
    fg, bg, bd = (T['ink2'], T['subtle'], T['line']) if mine else (T['ink2'], T['track'], T['line_strong'])
    return '<div style="display: flex; align-items: center; gap: 8px; background: %s; border: 1px solid %s; border-radius: 6px; padding: 6px 12px; font-size: 12px; color: %s;">%s<span><b style="color: %s;">%s</b>　%s</span></div>' % (
        bg, bd, fg, icon('lock', 14, T['ink4'], 2), T['ink'], t, sub)


def ap_card_expanded(a, foot=None, top='', st=None, left_level=None, left_text=None, tone='accent', lock=True):
    lk = lock_chip() if lock is True else (lock or '')
    head = '<div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px;">%s%s</div>' % (
        row(nowrap(a['no'], 14, T['ink'], 700) + cat('报备 · 额外赔偿') + cat('动作 · SP-API') + lk, 8),
        row(amt_inline(a['no']) + divider(True, 16) + ap_right(a, st, left_level, left_text), 12, extra='margin-left: auto;'))
    reason = '<div style="background: %s; border: 1px solid %s; border-radius: 6px; padding: 6px 12px; font-size: 13px; color: %s; line-height: 1.55;"><span style="font-weight: 700; color: %s;">理由</span>　签收后不到一周故障；09-03 答应补发的电池一周多未到；客户要求退款并威胁差评。</div>' % (
        T['subtle'], T['line'], T['ink2'], T['ink'])
    quote = '<div style="font-size: 12px; color: %s; line-height: 1.55; border-left: 2px solid %s; padding-left: 10px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">%s</div>' % (T['ink2'], T['accent_line'], DRAFTS['mateo_bound_es'])
    detail = col(
        kl('报备', row('额外赔偿 <b>MX$889.00</b>（≈ $49.39）' + muted('免退货全额退款 · 与下方退款为同一笔', 12), 8)) +
        kl('动作', row('亚马逊退款 MX$889.00' + cat('SP-API') + muted('批准后自动执行；失败自动重试 3 次，仍失败可转人工操作清单', 12), 8)) +
        kl('绑定回复', col(row(nowrap('Español · 退款成功后自动发出', 13, T['ink']) + link('展开原文与中文译文', 12, 'chev_d'), 12) + quote, 5)) +
        kl('责任', row(cat('产品质量问题') + nowrap('建议三组均 FSH 0 / 工厂 100，报备通过后另行协商', 12, T['ink3']), 8)), 8)
    f = foot if foot is not None else draft_like_foot(
        btn('批准', 'primary', 'md', 'check') + btn('驳回', 'secondary', 'md', 'x'),
        nowrap('批准后经 SP-API 退款，成功即发出绑定回复；自动展开下一张 002', 12, T['ink3']))
    return card(head + ap_meta(a) + top + reason + detail + f, pad='12px 18px', gap=9, tone=tone)


def draft_like_foot(left, right=''):
    return '<div style="display: flex; align-items: center; gap: 8px; padding-top: 12px; border-top: 1px solid %s;">%s<div style="flex: 1;"></div>%s</div>' % (T['line2'], left, right)


def ap_card_collapsed(a, chips, summary, st=None, left_level=None, left_text=None, extra_top='', tone=None, actions=None, extra_body='', banner=''):
    """折叠卡：左为单号、元信息与摘要；中为金额独立列（右对齐）；右为倒计时与按钮。
    banner 放在卡头下方（与展开卡的「备用审批人」横幅同位，D-35 ④）；extra_top 为卡底的状态行（超时、提醒、处理锁）。"""
    acts = actions if actions is not None else row(btn('批准', 'secondary', 'sm', 'check') + btn('驳回', 'secondary', 'sm', 'x'), 6)
    head = between(row(icon('chev_r', 14, T['ink4'], 2) + nowrap(a['no'], 14, T['ink'], 700) + chips, 8), ap_right(a, st, left_level, left_text))
    left = col(ap_meta(a) + text(summary, 12, T['ink2']), 5, 'flex: 1; min-width: 0px; padding-left: 22px;')
    amt = '<div style="min-width: 104px; flex-shrink: 0; display: flex; justify-content: flex-end;">%s</div>' % amt_block(a['no'])
    body = '<div style="display: flex; gap: 16px; align-items: flex-end;">%s%s%s</div>' % (left, amt, acts)
    eb = '<div style="padding-left: 22px;">%s</div>' % extra_body if extra_body else ''
    return card(head + banner + body + eb + extra_top, pad='10px 18px', gap=7, tone=tone)


AP_SUMMARY = {
    'AP-20260911-002': (cat('报备 · 快递费用') + cat('动作 · 积加'),
                        '报备快递费用 <b>$8.40</b>（错发换发）+ 易仓 US 出库整机黑色 ×1；责任：物流问题（易仓错发，向易仓索赔）。'),
    'AP-20260911-003': (cat('报备 · 快递费用') + cat('动作 · 工厂工作台'),
                        '报备快递费用 <b>$11.50</b>（生产厂直寄美国，云途）；批准后生成工厂寄件任务并发起比例协商，无绑定回复。'),
    'AP-20260911-004': (cat('动作 · Shopify Admin API') + nowrap('审批人：客服主管或售后负责人', 12, T['ink3']),
                        'Shopify 订单 #1057 改收货地址，批准后经 Shopify Admin API 执行，成功即发出英语绑定回复。'),
}

# D-23：提交审批后客户又来信时，审批卡显示非阻断提示「提交后客户又来信 N 封」，可展开查看原文（prd_c P15、6.3）。
# 示例来信 data.AP_NEW_MAIL 在演示时刻 10:20 之后（10:22），所以 P15 不显示，只在 StatesApproval A11 演示


def new_mail_hint(no, expanded=False, note=True):
    """审批卡上的非阻断提示（信息色，不影响批准）：折叠时为一行胶囊，展开后列出每封来信原文与 ✦ 中文译文。"""
    mails = AP_NEW_MAIL.get(no) or []
    if not mails:
        return ''
    pill_ = '<div style="display: inline-flex; align-items: center; gap: 6px; font-size: 12px; font-weight: 600; color: %s; background: %s; border: 1px solid %s; border-radius: 6px; padding: 0px 8px; line-height: 22px; white-space: nowrap; flex-shrink: 0;">%s提交后客户又来信 %d 封<span style="font-weight: 400; color: %s;">· %s</span><span style="display: inline-flex; align-items: center; gap: 2px; font-weight: 500; color: %s;">%s%s</span></div>' % (
        T['info'], T['info_bg'], T['info_line'], icon('message', 13, T['info'], 2), len(mails), T['ink3'], mails[-1]['at'],
        T['accent'], '收起' if expanded else '展开原文', '' if expanded else icon('chev_d', 12, T['accent'], 2))
    if not expanded:
        return pill_
    items = ''.join(
        '<div style="display: flex; flex-direction: column; gap: 3px; border-left: 2px solid %s; padding-left: 10px;"><div style="font-size: 12px; color: %s;"><b style="color: %s;">%s</b> · %s · 提交审批之后</div><div style="font-size: 13px; color: %s; line-height: 1.55;">%s</div><div style="display: flex; align-items: center; gap: 6px; font-size: 12px; color: %s;">%s%s</div></div>' % (
            T['info_line'], T['ink4'], T['ink2'], m['from'], m['at'], T['ink'], m['en'], T['ink3'], ai_badge('译文', 11), m['zh']) for m in mails)
    nt = muted('不影响批准。绑定回复发送前会再校验，有新来信时暂停，由发起人确认后再发（R-AP-06）。', 12) if note else ''
    return '<div style="display: flex; flex-direction: column; gap: 8px; background: %s; border: 1px solid %s; border-radius: 6px; padding: 8px 12px;">%s%s%s</div>' % (
        '#ffffff', T['info_line'], row(pill_, 8), items, nt)


# AP-004 改地址：原地址 → 新地址，逐字段对比（data.PRIYA_ADDRESS_DIFF）
PRIYA_ADDR = PRIYA_ADDRESS_DIFF


def addr_diff(shipped=False):
    """原地址 → 新地址逐字段对比（变更字段高亮）+ 积加发货状态（已发货标红风险）。"""
    cells = ''
    for k, old, new in PRIYA_ADDR:
        ch = old != new
        nv = '<span style="background: %s; color: %s; font-weight: 600; border-radius: 4px; padding: 0px 4px;">%s</span>' % (T['accent_bg'], T['accent_ink'], new) if ch else \
            '<span style="color: %s;">%s</span>' % (T['ink3'], new)
        ov = '<span style="color: %s;%s">%s</span>' % (T['ink4'], ' text-decoration: line-through;' if ch else '', old)
        cells += '<div style="display: flex; flex-direction: column; gap: 2px; min-width: 0px;"><div style="font-size: 11px; color: %s;">%s</div><div style="font-size: 12px; line-height: 18px; white-space: nowrap;">%s</div><div style="font-size: 12px; line-height: 18px; white-space: nowrap;">%s</div></div>' % (
            T['ink4'], k, ov, nv)
    grid_ = '<div style="display: grid; grid-template-columns: 30px 108px 70px 96px 28px 44px; gap: 10px; align-items: end;"><div style="display: flex; flex-direction: column; gap: 2px; font-size: 11px; color: %s;"><div>&nbsp;</div><div style="line-height: 18px;">原</div><div style="line-height: 18px;">新</div></div>%s</div>' % (T['ink4'], cells)
    ship = chip('积加发货状态：已发货 · 改地址有风险', 'danger', 11, 'alert') if shipped else chip('积加发货状态：未发货', 'success', 11, 'check_c')
    return '<div style="display: flex; align-items: center; gap: 16px; background: %s; border: 1px solid %s; border-radius: 6px; padding: 7px 12px;">%s<div style="flex: 1;"></div>%s</div>' % (
        T['subtle'], T['line'], grid_, ship)


# 执行日志：「失败后重试成功」按中性灰 + 信息图标显示（不是失败，也不需要关注）——data.APPROVAL_LOG_OVERRIDE
LOG_OVERRIDE = APPROVAL_LOG_OVERRIDE


def exec_log():
    out = ''
    for i, (tm, title, src, ref, tone) in enumerate(APPROVAL_LOG_TODAY):
        tone, ref = LOG_OVERRIDE.get(tm, (tone, ref))
        warn = tone == 'danger'  # 失败项红色（P15 规格，票 14 · D14）；重试后成功为中性灰
        neu = tone == 'neutral'
        ic = icon('x_c', 15, T['bad'], 2) if warn else (icon('info', 15, T['ink3'], 2) if neu else icon('check_c', 15, T['ok_solid'], 2))
        bg = 'background: %s; border: 1px solid %s; border-radius: 6px; padding: 8px 10px;' % (T['bad_bg'], T['bad_line']) if warn else \
            ('background: %s; border: 1px solid %s; border-radius: 6px; padding: 8px 10px;' % (T['subtle'], T['line']) if neu else 'padding: 2px 10px;')
        out += '<div style="display: flex; gap: 10px; align-items: flex-start; %s"><div style="width: 38px; flex-shrink: 0; font-size: 12px; color: %s; font-variant-numeric: tabular-nums; padding-top: 1px;">%s</div><div style="padding-top: 1px;">%s</div><div style="flex: 1; min-width: 0px; display: flex; flex-direction: column; gap: 1px;"><div style="font-size: 13px; font-weight: 600; color: %s;">%s</div><div style="font-size: 12px; color: %s;">%s</div><div style="font-size: 12px; color: %s;">%s</div></div></div>' % (
            bg, T['ink4'], tm, ic, T['ink'], title, T['ink3'], src, T['bad'] if warn else (T['ink3'] if neu else T['ink4']), ref)
    return out


def kvl(k, v, kw=72):
    """规则摘要：键在左、值左对齐（长值换行不掉到右侧）。"""
    return '<div style="display: flex; gap: 10px; align-items: baseline; font-size: 12px; line-height: 1.5;"><div style="width: %dpx; flex-shrink: 0; color: %s;">%s</div><div style="flex: 1; min-width: 0px; color: %s;">%s</div></div>' % (
        kw, T['ink3'], k, T['ink'], v)


def rules_card():
    return card(col(kvl('审批人', '含报备 → 客服主管；只含动作 → 客服主管或售后负责人') +
                    kvl('时限', '%s；剩 %s时提醒你，并同时提醒备用审批人王磊' % (FILING_LIMIT, FILING_REMIND)) +  # 取 P23 报备规则（票 08-5）
                    kvl('超时', '标记已超时，通知发起人与其他审批人') +
                    kvl('处理锁', '打开即加锁，其他审批人只读，防重复审批；关闭审批单或 10 分钟无操作释放') +
                    kvl('执行失败', '1、5、15 分钟自动重试 3 次') +
                    kvl('人工操作清单', '接口失败时兜底；指派发起人，4 个工作小时内回填'), 5),
                title='规则摘要', pad='12px 14px', gap=8)


def kbd_tabs(tabs_html):
    """页签右侧：处理顺序说明小字（不设快捷键）。"""
    tb = tabs_html.replace('border-bottom: 1px solid %s;">' % T['line'], 'border-bottom: 0px;">', 1)
    hint = row(nowrap('按截止时间排序 · 批准后自动展开下一张', 12, T['ink4']), 6)
    return '<div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid %s;">%s%s</div>' % (T['line'], tb, hint)


def p15():
    tabs_html = kbd_tabs(tabs([('待我审批', 4), ('我发起的', None), ('人工操作清单', 0), ('已处理', None)], '待我审批'))
    note = row(icon('info', 14, T['ink4']) + nowrap('含报备的由客服主管审批，时限 %s' % FILING_LIMIT, 12, T['ink3']), 6)
    head = page_head('审批', None, note, tabs_html)
    cards = ap_card_expanded(AP['AP-20260911-001'])
    for no in ('AP-20260911-002', 'AP-20260911-003', 'AP-20260911-004'):
        ch, sm = AP_SUMMARY[no]
        cards += ap_card_collapsed(AP[no], ch, sm, extra_body=addr_diff() if no == 'AP-20260911-004' else '')
    left = col(between(row(text('按截止时间', 12, T['ink3']) + icon('sort', 13, T['ink4']), 4), row(filter_chip('类型', '全部') + filter_chip('店铺', '全部'), 6)) + cards, 9, 'flex: 1; min-width: 0px;')
    log = card(col(exec_log(), 6), title='执行日志 · 今日', extra=link('全部日志', 12, 'chev_r'), pad='12px 14px', gap=10)
    right = col(log + rules_card(), 12, 'width: 372px; flex-shrink: 0;')
    body = head + '<div style="flex: 1; min-height: 0px; display: flex; gap: 16px; padding: 14px 24px;">%s%s</div>' % (left, right)
    return app('zhoumin', '审批', ['审批', '待我审批'], body)


# ================================================================ P16 知识库（赵倩）
KB_TONE = {'有效': 'success', '即将过期': 'warning', '已过期': 'muted', '已停用': 'muted'}


def kb_state(t):
    """知识条目状态（STATE_TONE 未收录，按语义补：有效 success / 即将过期 warning / 已过期、已停用 muted）。"""
    return chip(t, KB_TONE.get(t, 'neutral'), 11, dot=True)


LAYER_SHORT = {'政策规则': '政策规则', '故障排查树': '故障排查树', '产品事实表': '产品事实表', '模板与素材': '模板与素材'}


def cat_nav(items, active):
    out = ''
    for name, n, ic in items:
        on = name == active
        out += '<div style="display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-radius: 6px; background: %s;">%s<div style="flex: 1; font-size: 13px; font-weight: %d; color: %s; white-space: nowrap;">%s</div><div style="font-size: 12px; color: %s; font-variant-numeric: tabular-nums;">%s</div></div>' % (
            T['accent_bg'] if on else 'transparent', icon(ic, 15, T['accent'] if on else T['ink3']), 700 if on else 500, T['accent_ink'] if on else T['ink2'], name, T['accent_ink'] if on else T['ink4'], n)
    return out


# 待审核取 data.KB_REVIEW（19-2）；知识缺口聚类取 data.KB_GAP_CLUSTERS（与 StatesAdmin K12、K13 一致）
GAP_CLUSTERS = KB_GAP_CLUSTERS
GAP_TONE = {'置信度低于 60%': 'warning', '拒绝原因：知识错误': 'danger', '抽检原因：知识错误': 'danger', '转人工': 'neutral', '转人工 · AI 知识不足': 'neutral',
            '转人工 · 无法识别意图': 'neutral', '修改归为改事实': 'neutral'}


def kb_pagination(total_text, page=1, pages=14):
    return between(muted(total_text), row(btn('上一页', 'secondary', 'sm', disabled=True, reason='已在第 1 页') + nowrap('%d / %d' % (page, pages), 12, T['ink2']) +
                                          btn('下一页', 'secondary', 'sm'), 8))


def review_tag(tag):
    """待审核的来源标签（19-2）：FAQ 候选为中性，✦ 起草的为 AI 色。"""
    return chip(tag.replace('✦ ', ''), 'accent', 10, 'spark') if tag.startswith('✦') else chip(tag, 'neutral', 10)


def gap_state(name):
    """缺口簇的起草状态（v2.50）：系统每周一聚类后自动 ✦ 起草；政策规则由客服主管审核（R-KB-01），其余写「已起草 · 待审核」。"""
    if name not in KB_GAP_DRAFTED:
        return ''
    return chip('政策规则 · 待客服主管审核' if KB_GAP_DRAFTED[name] == '政策规则' else '已起草 · 待审核', 'accent', 10, 'spark')


def gap_btn(name):
    """已有草稿的簇按钮「重新起草」（新草稿替换待审核里的旧草稿）；超出每周上限、还没有草稿的「✦ AI 起草条目」（R-KB-04，v2.50）。"""
    return btn('重新起草', 'ghost', 'sm', 'refresh') if name in KB_GAP_DRAFTED else btn('✦ AI 起草条目', 'accent_outline', 'sm')


def kb_summary_cards():
    rv = ''.join('<div style="display: flex; align-items: center; gap: 8px; min-width: 0px;"><div style="flex: 1; min-width: 0px;">%s</div>%s</div>' % (
        ellipsis(q, 12, T['ink'], 500), review_tag(tag)) for q, tag, ref, who in KB_REVIEW)
    review = card(col(rv, 8), title=row(text('待审核', 13, T['ink'], 700) + badge_count(len(KB_REVIEW), 'accent') + nowrap('分给我的', 12, T['ink4']), 6), extra=link('去审核', 12, 'chev_r'),
                  pad='12px 14px', gap=8, style='min-width: 0px;')
    gl = ''
    for name, site, lang, qs in GAP_CLUSTERS:
        gl += '<div style="display: flex; align-items: center; gap: 8px; min-width: 0px;"><div style="flex: 1; min-width: 0px; display: flex; align-items: center; gap: 6px;">%s%s%s</div>%s</div>' % (
            ellipsis(name, 12, T['ink'], 600), nowrap('×%d' % len(qs), 12, T['ink2'], 700), nowrap('%s · %s' % (site, lang), 11, T['ink4']),
            row(gap_state(name) + gap_btn(name), 6))
    n = sum(len(c[3]) for c in GAP_CLUSTERS)
    gaps = card(col(gl, 6) + muted('每周一聚类，系统为新出现的簇自动 ✦ 起草（每周最多 10 条）。AI 起草的条目进入待审核，审核后才生效。', 11),
                title=row(text('知识缺口', 13, T['ink'], 700) + badge_count(n, 'accent') + nowrap('按问题聚成 %d 类' % len(GAP_CLUSTERS), 12, T['ink4']), 6),
                extra=link('全部缺口', 12, 'chev_r'), pad='12px 14px', gap=8, style='min-width: 0px;')
    return grid(review + gaps, template='minmax(0, 0.9fr) minmax(0, 1.1fr)', gap=12)


def p16():
    total_n = sum(KB_COUNTS[k] for k in ('产品事实表', '政策规则', '故障排查树', '模板与素材', '沉淀问答'))
    tabs_html = tabs([('条目', None), ('素材库', None), ('待审核', KB_COUNTS['待审核']), ('知识缺口', KB_COUNTS['知识缺口'])], '条目')
    # 19-3（D-37）：去掉「上传文档」，只留「新建条目」；上线前批量录入走部署子命令 import-knowledge（19-11）
    head = page_head('知识库', '四层知识与沉淀问答，按店铺、语言、渠道与意图生效', btn('新建条目', 'primary', 'md', 'plus'), tabs_html)
    nav = col(label('分类', 'padding: 0px 10px;') + cat_nav([('全部', total_n, 'book'), ('产品事实表', KB_COUNTS['产品事实表'], 'file'), ('政策规则', KB_COUNTS['政策规则'], 'shield'),
                                                         ('故障排查树', KB_COUNTS['故障排查树'], 'merge'), ('模板与素材', KB_COUNTS['模板与素材'], 'image'), ('沉淀问答', KB_COUNTS['沉淀问答'], 'message')], '全部'), 2) + \
        col(label('有效期', 'padding: 0px 10px;') + cat_nav([('即将过期', 1, 'clock'), ('已过期', 0, 'x_c')], None), 2)
    nav_panel = '<div style="width: 188px; flex-shrink: 0; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 16px; box-shadow: 0 1px 2px rgba(16,20,35,0.04); overflow: hidden; margin: 10px 0px 14px 24px; padding: 14px 10px; display: flex; flex-direction: column; gap: 18px;">%s</div>' % (T['line'], nav)

    rows = []
    for (title, layer, store, lang, ch, owner, exp, hits, st) in [KB[i] for i in (0, 1, 2, 3, 5, 8)]:
        exp_html = nowrap(exp, 12, T['warn'] if st == '即将过期' else T['ink2'])
        rows.append([text(title, 13, T['ink'], 600), cat(layer), text(store, 12, T['ink2']), nowrap(lang, 12, T['ink2']), nowrap(ch, 12, T['ink2']),
                     nowrap(owner, 12, T['ink2']), exp_html, nowrap(str(hits), 13, T['ink']), kb_state(st)])
    cols = [('标题', 'left'), ('层', 'left'), ('适用店铺', 'left'), ('语言', 'left'), ('渠道', 'left'), ('负责人', 'left'), ('有效期', 'left'), ('30 天命中', 'right'), ('状态', 'left')]
    tbl = mtable(cols, rows, 'minmax(0, 1fr) 78px 128px 40px 44px 38px 72px 52px 70px', selected={0}, py=10)
    filt = between(search_box('搜索标题、正文', '220px', shortcut=False), row(filter_chip('店铺') + filter_chip('语言') + filter_chip('渠道') + filter_chip('意图') + filter_chip('状态'), 6))
    exp = banner('warning', '1 条知识将在 7 天内过期', 'Q3 促销运费政策 2026-09-15 到期，已提醒负责人周敏。过期后不参与 AI 检索。',
                 row(btn('续期', 'secondary', 'sm', 'calendar') + btn('停用', 'danger_outline', 'sm'), 6))
    main = '<div style="flex: 1; min-width: 0px; padding: 14px 20px; display: flex; flex-direction: column; gap: 12px;">%s%s%s%s%s</div>' % (
        exp, kb_summary_cards(), filt, tbl, kb_pagination('共 %d 条' % total_n, 1, 14))

    k0 = KB[0]
    summ = col(''.join('<div style="display: flex; gap: 8px; font-size: 13px; color: %s; line-height: 1.55;"><div style="width: 14px; flex-shrink: 0; color: %s; font-weight: 600;">%d.</div><div>%s</div></div>' % (T['ink'], T['ink3'], i + 1, s) for i, s in enumerate([
        '轨迹停滞满 5 天，或已超过预计送达日期，视为物流异常。',
        '先向承运商发起查件，并告知客户预计答复时间。',
        '客户有明确用车期限，或停滞超过 7 天：补发，报备快递费用。',
        '亚马逊 FBM 订单按「FBM 补发标准」选承运方式。',
    ])), 5)
    refs = col(''.join('<div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px;"><div style="display: flex; align-items: center; gap: 8px; min-width: 0px;"><div style="color: %s; font-weight: 600; white-space: nowrap;">%s</div><div style="color: %s; white-space: nowrap;">%s</div></div>%s</div>' % (
        T['accent'], no, T['ink2'], nm, st) for no, nm, st in [('T-20260910-0192', 'Sarah Mitchell', state('待审草稿')), ('T-20260901-0059', 'Priya Raman', state('已关闭'))]), 8)
    prev = col(
        col(row(cat(k0[1]) + kb_state(k0[8]), 6) + text(k0[0], 16, T['ink'], 700) + muted('负责人 %s · 更新于 08-28 · 版本 3' % k0[5], 12), 6) +
        divider() + col(label('正文摘要') + summ, 8) + divider() +
        col(label('适用范围') + kv('店铺', k0[2]) + kv('语言', k0[3]) + kv('渠道', k0[4]) + kv('意图', '、'.join(KB_INTENTS.get(k0[0], ['全部意图']))) +
            kv('有效期', k0[6]) + kv('近 30 天命中', '%d 次' % k0[7]), 6) + divider() +
        col(label('引用它的最近工单') + refs, 8) +
        row(btn('编辑', 'secondary', 'sm', 'edit') + btn('停用', 'danger_outline', 'sm') + spacer() + link('查看全文', 12, 'chev_r'), 8), 14)
    prev_panel = '<div style="width: 336px; flex-shrink: 0; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 16px; box-shadow: 0 1px 2px rgba(16,20,35,0.04); overflow: hidden; margin: 10px 24px 14px 0px; padding: 16px 18px; display: flex; flex-direction: column; gap: 14px;">%s</div>' % (T['line'], prev)
    body = head + '<div style="flex: 1; min-height: 0px; display: flex;">%s%s%s</div>' % (nav_panel, main, prev_panel)
    return app('zhaoqian', '知识库', ['知识库', '条目'], body)


# ================================================================ P17 报表（周敏）
def legend(items):
    return row(''.join('<div style="display: flex; align-items: center; gap: 6px; font-size: 12px; color: %s; white-space: nowrap;"><div style="width: 10px; height: 10px; border-radius: 2px; background: %s;"></div>%s</div>' % (T['ink2'], c, t) for t, c in items), 14)


def drill_tip(title, lines, target):
    """悬停下钻提示：数值 + 「点击查看明细 → P04 / P13」。"""
    body = ''.join('<div style="color: rgba(255,255,255,0.82);">%s</div>' % l for l in lines)
    return '<div style="background: %s; color: #ffffff; font-size: 12px; line-height: 1.5; border-radius: 8px; padding: 7px 10px; box-shadow: %s; white-space: nowrap; display: flex; flex-direction: column; gap: 1px;"><div style="font-weight: 600;">%s</div>%s<div style="display: flex; align-items: center; gap: 4px; margin-top: 3px; padding-top: 4px; border-top: 1px solid rgba(255,255,255,0.18); font-weight: 600; color: #c7d2fe;">点击查看明细 → %s</div></div>' % (
        T['ink'], SHADOW_MD, title, body, target)


def stacked_columns(data, h=150, ymax=60, step=20, colors=(T['amazon'], T['shopify']), hover=None, tip='', drop=40):
    """每日工单量：纵向堆叠柱（2px 表面间隔、4px 圆角顶端、顶端直标合计）。hover：悬停柱下标，tip 显示在其左侧；drop：提示底边低于柱顶的距离（卡片窄时加大，免得盖住图例）。"""
    grid_ = ''
    for v in range(0, ymax + 1, step):
        y = h - v * h / ymax
        grid_ += '<div style="position: absolute; left: 28px; right: 0px; top: %.1fpx; height: 1px; background: %s;"></div><div style="position: absolute; left: 0px; width: 22px; top: %.1fpx; font-size: 11px; color: %s; text-align: right; font-variant-numeric: tabular-nums;">%d</div>' % (
            y, T['line2'] if v else T['line'], y - 8, T['ink4'], v)
    bars = ''
    for i, (d, a, b) in enumerate(data):
        ha, hb = a * h / ymax, b * h / ymax
        on = i == hover
        band = '<div style="position: absolute; left: 0px; right: 0px; top: 0px; bottom: 0px; background: %s; border-radius: 6px;"></div>' % T['accent_bg'] if on else ''
        tp = '<div style="position: absolute; right: calc(50%% + 22px); bottom: %.1fpx; z-index: 2;">%s</div>' % (ha + hb - drop, tip) if on else ''
        bars += ('<div style="flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; height: %dpx; position: relative;">%s'
                 '<div style="position: relative; font-size: 11px; font-weight: 600; color: %s; margin-bottom: 4px; font-variant-numeric: tabular-nums;">%d</div>'
                 '<div style="position: relative; width: 28px; height: %.1fpx; background: %s; border-radius: 4px 4px 0px 0px; margin-bottom: 2px;"></div>'
                 '<div style="position: relative; width: 28px; height: %.1fpx; background: %s;"></div>%s</div>') % (h, band, T['ink'] if on else T['ink2'], a + b, hb - 2, colors[1], ha, colors[0], tp)
    xl = ''.join('<div style="flex: 1; text-align: center; font-size: 11px; color: %s; font-variant-numeric: tabular-nums;">%s</div>' % (T['ink3'], d) for d, _, _ in data)
    return '<div style="display: flex; flex-direction: column; gap: 6px;"><div style="position: relative; height: %dpx;">%s<div style="position: absolute; left: 36px; right: 8px; top: 0px; bottom: 0px; display: flex; align-items: flex-end; gap: 14px;">%s</div></div><div style="display: flex; gap: 14px; padding: 0px 8px 0px 36px;">%s</div></div>' % (
        h, grid_, bars, xl)


def hbars(items, fmt, vmax, color=T['accent'], lw=112, h=10, gap=9, vw=64, hover=None, tip=''):
    """横向条形。hover：悬停条下标（该行浅底高亮，tip 浮在条末端右下方）。"""
    out = ''
    for i, (name, v) in enumerate(items):
        pct = v * 100.0 / vmax
        on = i == hover
        tp = '<div style="position: absolute; left: %.1f%%; top: %dpx; z-index: 2;">%s</div>' % (min(pct * 0.5, 30), h + 8, tip) if on else ''
        bg = ' background: %s; border-radius: 6px; margin: -3px -6px; padding: 3px 6px;' % T['accent_bg'] if on else ''
        out += '<div style="display: flex; align-items: center; gap: 10px;%s"><div style="width: %dpx; flex-shrink: 0; font-size: 12px; color: %s; white-space: nowrap;">%s</div><div style="flex: 1; height: %dpx; position: relative;"><div style="position: absolute; left: 0px; top: 0px; bottom: 0px; width: %.1f%%; background: %s; border-radius: 0px 4px 4px 0px;"></div>%s</div><div style="width: %dpx; flex-shrink: 0; text-align: right; font-size: 12px; font-weight: 600; color: %s; font-variant-numeric: tabular-nums; white-space: nowrap;">%s</div></div>' % (
            bg, lw, T['ink2'] if not on else T['ink'], name, h, pct, color, tp, vw, T['ink'], fmt(v))
    return col(out, gap)


def lock_tag(t='本月 · 不随时间筛选'):
    return chip(t, 'muted', 11, 'lock')


def chart_card(title, sub, body, extra=None, tag=''):
    t = col(row(text(title, 13, T['ink'], 700) + tag, 8) + muted(sub, 12), 1)
    return card(body, title=t, extra=extra or link('查看明细', 12, 'chev_r'), pad='14px 18px', gap=12, style='min-width: 0px;')


def report_desc():
    """P17 标题下的数据来源说明：「更新于」取 Gmail、亚马逊订单、Shopify 订单中最旧的一次同步（data.report_updated，D-24）。"""
    return '数据来源：工单系统、登记台账、平台订单 · 更新于 %s' % report_updated()


def p17():
    head = page_head('报表', report_desc(), btn('导出', 'secondary', 'md', 'download'))
    # 指标数字为示例；界面不显示「指标为示例数据」（图注，待办 24 协调者 10-14 决定 Q1）
    filt = row(seg(['近 7 天', '本月', '自定义'], '近 7 天') + nowrap('09-05 至 09-11', 12, T['ink3']) + divider(True, 16) +
               filter_chip('店铺', '全部') + filter_chip('站点', '全部') + filter_chip('标签'), 8)
    R = REPORT
    kpis = grid(kpi('工单量', str(R['tickets_week']), R['tickets_delta'], 'muted', '近 7 天 · 客户来信新建或重开') +
                kpi('首响中位数', R['frt_median'], R['frt_delta'], 'success', '来信到首次回复 · 按来信到达归期') +
                kpi('SLA 达标率（亚马逊）', R['sla_rate'], R['sla_delta'], 'success', '未达标 %d 封' % R['sla_miss']) +
                kpi('草稿采纳率', R['adopt_rate'], R['adopt_delta'], 'success', R['adopt_split']) +
                kpi('自动发送占比', R['auto_rate'], R['auto_delta'], 'muted', R['auto_note']), 5, 12)  # 两项也带上期对比（16-12，v2.50）；自动发送占比一律中性色

    d10 = [x for x in R['daily'] if x[0] == '09-10'][0]
    # 下钻到 P04 带与指标同口径的条件：新建或重开日期 + 来源客户（P04 以「来自报表」芯片显示，I16）
    tip_d = drill_tip('09-10 · %d 单' % (d10[1] + d10[2]), ['亚马逊 %d · Shopify 与邮件 %d' % (d10[1], d10[2])], 'P04 工单（%s）' % P1_DRILL['label'])
    daily = chart_card('每日工单量', '按渠道堆叠 · 近 7 天 · 点柱下钻', legend([('亚马逊', T['amazon']), ('Shopify 与邮件', T['shopify'])]) +
                       stacked_columns(R['daily'], 184, 80, 20, hover=R['daily'].index(d10), tip=tip_d, drop=96))
    ic = intent_counts(R['tickets_week'], R['intents'])
    by_pct = {p: ic[n] for n, p in R['intents']}  # 示例百分比各不相同，可按百分比取单数
    fmt_i = lambda v: '%d%% · <span style="font-weight: 400; color: %s;">%d 单</span>' % (v, T['ink3'], by_pct[v])
    intents = chart_card('意图分布', '近 7 天工单主意图占比 · 共 %d 单 · 点条下钻 → P04' % R['tickets_week'],
                         hbars(R['intents'], fmt_i, 35, T['accent'], 124, 12, 17, 96))

    cbr = cost_by_resp()
    order = sorted(cbr.items(), key=lambda x: -x[1])
    lt = ledger_totals()
    tot = round(sum(cbr.values()), 2)
    tip_c = drill_tip('%s · %s' % (order[0][0], money(order[0][1])), ['本月登记台账，不含待确认'], 'P13 登记台账（已按责任筛选）')
    # 卡头总额即售后成本（R-AS-08、D-24），不单设指标卡
    cost = chart_card('售后成本按责任类型', '产品成本 + 运费 + 额外赔偿 + 其他',
                      between(row(text(money(tot), 20, T['ink'], 700) + muted('售后成本 · %d 单 · 来自登记台账，不含待确认 · 点条下钻' % lt['count'], 12), 8, 'baseline'), '') +
                      hbars(order, money, 130, T['accent'], 96, hover=0, tip=tip_c), tag=lock_tag())

    # 票 07-5（D-33 ⑤）：只在有财务权限时显示；「本月」按比例确认时间归月（与 6.7、P14 一致）；随店铺、站点筛选，不随标签；下钻 P14。
    # Leader 2026-12-04 补定：比例未定的单还没归月，只出现在当月，单列一行（张数与 ≈ 金额），不并入已确认的合计、不进批次
    sc = settle_counts()
    conf = round(lt['settled'] + lt['pending'], 2)
    parts = [('已结算', lt['settled'], T['ok_solid'], sc['settled'], ' · 批次 FQD-A、FZJ-A'), ('待结算', lt['pending'], T['accent'], sc['pending'], ' · 进入 09-30 月末生成的 FQD-B')]
    bar, rows_, line = settle_progress(parts, conf)  # 与 P14 第一格共用（D-35 ③）
    und = '<div style="border-top: 1px solid %s; padding-top: 8px;">%s</div>' % (T['line2'], line(T['line_strong'], '比例未定 · 按建议比例估算，不并入已确认、不进批次', sc['undecided'], '≈ ' + money(lt['undecided']), T['ink3'], 500))
    per = lambda c: '<div>生产厂 %s 已确认 <b style="color: %s;">%s</b>%s</div>' % (
        c, T['ink'], money(round(factory_totals(c)['settled'] + factory_totals(c)['pending'], 2)), ' · 未定 ≈ %s' % money(factory_totals(c)['undecided']) if factory_totals(c)['undecided'] else '')
    fac = chart_card('工厂承担与结算进度', '生产厂 FQD、FZJ · 点分段下钻 → P14', tag=lock_tag(), body=
                     row(text(money(conf), 20, T['ink'], 700) + muted('工厂承担 · 已确认 %d 单（比例已确认，进入本月批次）' % (sc['settled'] + sc['pending']), 12), 8, 'baseline') + bar + rows_ + und +
                     '<div style="display: flex; gap: 16px; border-top: 1px solid %s; padding-top: 8px; font-size: 12px; color: %s;">%s</div>' % (T['line2'], T['ink3'], per('FQD') + per('FZJ')))
    # 16-11（D-37）：拒绝与转人工原因，近 7 天按原因计数，拒绝与转人工分两组，点条下钻 P04（带「来自报表」芯片）
    fmt_n = lambda v: '%d 封' % v
    rj, ho = R['reject_reasons'], R['handoff_reasons']
    # 每组只画前 4 条，其余在组头右侧写「另有 …」，组头合计含全部
    grp = lambda t, items: between(row(nowrap(t, 12, T['ink2'], 600) + nowrap('%d 封' % sum(v for _, v in items), 12, T['ink4']), 6),
                                   nowrap('另有' + '、'.join('%s %d 封' % (k, v) for k, v in items[4:]), 11, T['ink4']) if items[4:] else '')
    reasons = chart_card('拒绝与转人工原因', '近 7 天 · 点条下钻 → P04',
                         col(grp('拒绝草稿', rj) + hbars(rj[:4], fmt_n, 8, T['accent'], 120, 8, 6, 40), 6) +
                         col(grp('转人工', ho) + hbars(ho[:4], fmt_n, 15, T['accent'], 120, 8, 6, 40), 6))
    charts = grid(daily + intents + reasons, template='minmax(0, 1.2fr) minmax(0, 0.9fr) minmax(0, 0.9fr)', gap=14) + grid(cost + fac, template='minmax(0, 1fr) minmax(0, 1fr)', gap=14)
    return app('zhoumin', '报表', ['报表', '概览'], head + content(filt + kpis + charts, '14px 24px', 12))


if __name__ == '__main__':
    save('Actions.dc.html', p15())
    save('KnowledgeBase.dc.html', p16())
    save('Reports.dc.html', p17())
    print('ok')
