# -*- coding: utf-8 -*-
"""设置补充页：P25 模型（SettingsModels）、P26 系统状态（SettingsHealth），刘洋 · 管理员（D-21）。
沿用 build_settings.spage 外壳与左侧设置菜单（当前项高亮）；数据取 data.MODEL_USES、MODEL_BREAKER_DEMO、HEALTH。
只用 ui.py 组件与 T 色板组合。"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui import *
from data import *
import build_settings as BS

USES = {u[0]: u for u in MODEL_USES}


# ================================================================ P25 模型
def table_bg(cols, rows, template, row_bg=None, row_tones=None, py=8):
    """样式同 ui.table，另支持整行底色（row_bg: {下标: 颜色}），用于熔断行黄底。"""
    head = ''.join('<div style="text-align: %s; min-width: 0px;">%s</div>' % (a, c) for c, a in cols)
    out = '<div style="display: grid; grid-template-columns: %s; gap: 12px; padding: 9px 16px; background: %s; border-bottom: 1px solid %s; font-size: 11px; font-weight: 600; color: %s; letter-spacing: 0.02em; white-space: nowrap;">%s</div>' % (
        template, T['subtle'], T['line'], T['ink4'], head)
    for i, r in enumerate(rows):
        tone = (row_tones or {}).get(i)
        bar = 'box-shadow: inset 3px 0 0 %s;' % {'warning': T['warn_solid'], 'danger': T['bad_solid'], 'accent': T['accent']}[tone] if tone else ''
        cells = ''.join('<div style="text-align: %s; min-width: 0px;">%s</div>' % (cols[j][1], c) for j, c in enumerate(r))
        out += '<div style="display: grid; grid-template-columns: %s; gap: 12px; padding: %dpx 16px; background: %s; border-bottom: 1px solid %s; font-size: 13px; color: %s; align-items: center; font-variant-numeric: tabular-nums; %s">%s</div>' % (
            template, py, (row_bg or {}).get(i, '#ffffff'), T['line2'], T['ink'], bar, cells)
    return '<div style="background: #ffffff; border: 1px solid %s; border-radius: 12px; overflow: hidden; display: flex; flex-direction: column; box-shadow: %s;">%s</div>' % (T['line'], SHADOW_XS, out)


def model_state(st):
    """用途状态：正常 / 已熔断（备用留空时排队重试）/ 已切到备用。"""
    if st == '正常':
        return chip('正常', 'success', 11, dot=True)
    return chip(st, 'warning', 11, dot=True)


THINK_NOTE = {'draft': '界面固定关', 'check': '界面固定关'}


def drift_line(code, which):
    """响应返回的实际型号与配置名不一致：模型名下写「实际 xxx」并标黄（v2.52，D-42 ⑥）。"""
    d = MODEL_DRIFT_DEMO.get((code, which))
    if not d:
        return ''
    key = code in ('triage', 'draft', 'check')
    effect = ('已暂停相关意图的自动发送并重跑回归' if which == 'main' else '已重跑备用的硬规则层') if key else '不涉及意图，只记录并通知管理员'
    tip = '%s 起响应返回 %s，与配置名不一致；%s' % (d[1], d[0], effect)
    return '<div title="%s" style="display: flex;">%s</div>' % (tip, chip('实际 %s' % d[0], 'warning', 10))


def backup_check_line(code):
    """triage、draft、check 的备用模型要过硬规则层：「硬规则层已过 · 日期」或「未过 · 已停用」（v2.52，D-42 ⑥）。"""
    k = MODEL_BACKUP_CHECK.get(code)
    if not k:
        return ''
    tip = '备用只需过硬规则层（每条样例连续 5 次通过）；改备用或备用的实际型号变了立即重跑，未过时备用停用，主模型熔断按主备都不可用处理（E-03）'
    if k[0] == '已过':
        return '<div title="%s">%s</div>' % (tip, row(icon('check_c', 12, T['ok'], 2) + nowrap('硬规则层已过 · %s' % k[1], 11, T['ink3']), 4))
    return '<div title="%s">%s</div>' % (tip, row(icon('x_c', 12, T['bad'], 2) + nowrap('未过 · 已停用', 11, T['bad'], 600), 4))


def model_cell(name_html, *lines):
    extra = ''.join(lines)
    return col(name_html + extra, 3) if extra else name_html


def p25_table():
    cols = [('用途', 'left'), ('主模型', 'left'), ('备用模型', 'left'), ('思考', 'left'), ('时限', 'right'), ('提示词', 'left'),
            ('状态', 'left'), ('近 24h 调用', 'right'), ('失败率', 'right'), ('成本', 'right'), ('', 'right')]
    rows, bg, tones = [], {}, {}
    brk = MODEL_BREAKER_DEMO['use']
    for i, (code, name, main, backup, think, tmo, pv, st, calls, fail, cost) in enumerate(MODEL_USES):
        c, c2 = T['ink'], T['ink2']
        use = row(nowrap(name, 13, c, 600) + nowrap(code, 12, T['ink4']), 6)
        main_html = ellipsis(main, 13, c)
        back_html = ellipsis(backup, 13, T['ink2'] if backup not in ('未配置', '—') else T['ink4'])
        if code == brk:
            main_html = row(ellipsis(main, 13, T['ink3']) + chip('熔断', 'danger', 11), 6)
            back_html = ellipsis(backup, 13, T['ink'], 600)  # 熔断期间由备用模型出结果
            bg[i], tones[i] = T['warn_bg'], 'warning'
        th = col(nowrap(think, 13, c2) + (nowrap(THINK_NOTE[code], 11, T['ink4']) if code in THINK_NOTE else ''), 0)
        fail_c = T['warn'] if code == brk else c2
        main_html = model_cell(main_html, drift_line(code, 'main'))
        back_html = model_cell(back_html, drift_line(code, 'backup'), backup_check_line(code))
        rows.append([use, main_html, back_html, th, nowrap(tmo, 13, c2), nowrap(pv, 13, c2),
                     model_state(st), nowrap(calls, 13, c2), nowrap(fail, 13, fail_c, 600 if code == brk else 400), nowrap(cost, 13, c2), link('编辑', 12)])
    return table_bg(cols, rows, '136px minmax(0, 1fr) minmax(0, 1fr) 84px 44px 44px 120px 72px 52px 52px 28px', bg, tones, py=7)


def p25():
    b = MODEL_BREAKER_DEMO
    u = USES[b['use']]
    # 熔断后切到备用（ADR 0012 修订 2026-12-04；项目负责人 2026-12-04 同意对话类用途备用 gemini-3.5-flash）
    brk = banner('warning', '%s %s 的主模型 %s 起熔断，已切到备用 %s' % (u[1], u[0], b['at'], MODEL_BACKUP),
                 '%s；新的摘要改由备用模型生成，%s 自动试探恢复主模型，其他用途不受影响。熔断按「用途 × 模型」统计；渠道切换由 NewAPI 网关负责，模型切换在这里。' % (b['why'], b['probe']),
                 link('查看失败记录', 12, 'chev_r'))
    head = between(row(label('用途') + nowrap('%d 个' % len(MODEL_USES), 12, T['ink3']), 8),
                   row(icon('edit', 13, T['ink4']) + nowrap('「编辑」打开右侧抽屉：主备模型、思考、输出上限、时限、提示词版本、模式版本（K28）', 12, T['ink4']), 4))
    notes = col(row(icon('clock', 14, T['ink4']) + muted('时限分两档：后台按单次调用（%s）；界面上坐席在等的（%s）一律关思考、流式输出，超时提示坐席，不进重试。' % (MODEL_LIMITS_BG, MODEL_LIMITS_UI), 12), 6, 'flex-start') +
                row(icon('refresh', 14, T['ink4']) + muted('后台调用失败：1 分钟后重试主模型，仍失败这一封改用备用；主模型熔断打开时直接用备用（对话类用途为 %s，备用出的草稿一律待审，调用记录记响应返回的实际型号）；主备都不可用时 5、15 分钟再试，仍不行或 SLA 剩余不足 2 小时标「AI 未处理」（E-03）。' % MODEL_BACKUP, 12), 6, 'flex-start') +
                row(icon('lock', 14, T['ink4']) + muted('triage、draft、check 与意图相关：改动后须重新通过回归样例，才能用于自动发送（R-SD-06），抽屉内写明。', 12), 6), 6)
    inner = brk + col(head + p25_table(), 10) + notes
    return BS.spage('liuyang', '模型', '模型', '按用途配置主备模型，业务代码不写模型名；经 NewAPI 网关调用，渠道切换由网关负责，模型切换在这里。',
                    btn('查看调用记录', 'secondary', 'md', 'history'), inner, save_bar(0, '修改模型配置后在这里统一保存，并记入审计日志'),
                    h=940)  # v2.52 备用模型下加硬规则层与实际型号两行（D-42 ⑥），页面加高


# ================================================================ P26 系统状态
P26_H = 1120  # 模型熔断列出全部 11 个用途（含重排 rerank，ADR 0012 修订 2026-10-24）、卡内加「排队等 AI 的来信」一行（v2.52，D-42 ⑦）后的页面高度
def minutes(t):
    """「6m」「40s」→ 分钟；「—」为 0。"""
    if t.endswith('m'):
        return float(t[:-1])
    if t.endswith('s'):
        return float(t[:-1]) / 60.0
    return 0.0


def block(title, sub, body, extra=''):
    return col(between(row(label(title) + nowrap(sub, 12, T['ink3']), 8), extra) + body, 8, 'min-width: 0px;')


def p26_sources(H=None):
    H = H or HEALTH
    rows = [[nowrap(n, 13, T['ink'], 600), nowrap(t, 13, T['ink2']), nowrap(th, 13, T['ink3']), '<div style="display: flex;">%s</div>' % state(st),
             icon('chev_r', 14, T['ink4'], 2) if st != '已连接' else ''] for n, t, th, st in H['sources']]
    t = table([('数据源', 'left'), ('最近同步', 'left'), ('阈值', 'left'), ('状态', 'left'), ('', 'right')], rows, 'minmax(0, 1fr) 96px 72px 84px 14px', dense=True)
    return block('数据源同步', '%d 个 · 超过阈值为同步延迟（6.9）' % len(H['sources']), t, nowrap('异常行点开到渠道与店铺对应卡', 12, T['ink4']))


def p26_queues():
    rows, tones = [], {}
    for i, (n, wait, run, fail, oldest) in enumerate(HEALTH['queues']):
        late = minutes(oldest) > 5
        if late:
            tones[i] = 'warning'
        rows.append([nowrap(n, 13, T['ink'], 600), nowrap(str(wait), 13, T['ink2']), nowrap(str(run), 13, T['ink2']),
                     nowrap(str(fail), 13, T['ink'] if fail else T['ink4'], 600 if fail else 400),
                     chip(oldest, 'warning', 11, 'clock') if late else nowrap(oldest, 13, T['ink3'] if oldest != '—' else T['ink4'])])
    t = table([('任务', 'left'), ('等待', 'right'), ('进行中', 'right'), ('近 24h 失败', 'right'), ('最久等待', 'right')], rows,
              'minmax(0, 1fr) 56px 56px 84px 96px', dense=True, row_tones=tones)
    return block('后台任务队列', '%d 类任务 · 最久等待超过 5 分钟标黄' % len(HEALTH['queues']), t)


def p26_calls(H=None):
    """外部调用（近 1 小时）：含发信与 NewAPI（票 13 D37）；「查看调用记录」打开调用记录抽屉（K26，D-33 ⑧）。"""
    H = H or HEALTH
    rows = []
    for name, n, err, p95, quota in H['calls']:
        sys_, api = name.split(' · ', 1)
        bad = float(err.rstrip('%')) > 0
        rows.append([nowrap(sys_, 13, T['ink'], 600), nowrap(api, 13, T['ink2']), nowrap(n, 13, T['ink2']), nowrap(err, 13, T['warn'] if bad else T['ink2'], 600 if bad else 400),
                     nowrap(p95, 13, T['ink2']), nowrap(quota, 12, T['ink3'] if quota != '—' else T['ink4'])])
    t = table([('系统', 'left'), ('接口', 'left'), ('调用', 'right'), ('错误率', 'right'), ('P95', 'right'), ('配额', 'left')], rows,
              '92px minmax(0, 1fr) 44px 56px 48px 120px', dense=True)
    return block('外部调用', '近 1 小时 · 按系统 × 接口', t, link('查看调用记录', 12, 'chev_r'))


def p26_models():
    """模型熔断：各用途 × 主模型，当前熔断与近 24 小时切换次数（MODEL_BREAKER_DEMO 为当天唯一一次熔断）。"""
    b = MODEL_BREAKER_DEMO
    rows, tones = [], {}
    for i, (code, name, main, backup, *_rest) in enumerate(MODEL_USES):
        hit = code == b['use']
        if hit:
            tones[i] = 'warning'
        to = ('已切到 %s' % backup) if backup not in ('未配置', '—') else '未配置备用 · 排队重试'
        st = col('<div style="display: flex;">%s</div>' % chip('熔断 · %s 起' % b['at'], 'danger', 11, dot=True) +
                 nowrap('%s · %s 试探恢复' % (to, b['probe']), 11, T['ink3']), 2) if hit else '<div style="display: flex;">%s</div>' % chip('正常', 'success', 11, dot=True)
        rows.append([row(nowrap(name, 13, T['ink'], 600) + nowrap(code, 12, T['ink4']), 6), ellipsis(main, 13, T['ink2']), st,
                     nowrap('1' if hit else '0', 13, T['ink'] if hit else T['ink4'], 600 if hit else 400)])
    t = table([('用途', 'left'), ('主模型', 'left'), ('当前', 'left'), ('近 24h 切换', 'right')], rows, '150px 140px minmax(0, 1fr) 80px', dense=True, row_tones=tones)
    # 排队等 AI 的来信（v2.52，D-42 ⑦）：在等模型重试的来信条数与其中最早的到达时刻；没有积压时不显示（G10 ⑭ 的通知点开落到这里）
    bl = AI_BACKLOG_DEMO
    if bl['n']:
        tip = '在等模型重试的来信：单次失败后 1 分钟重试，主备都不可用时 5、15 分钟再试，仍不行转人工并标「AI 未处理」（E-03）'
        foot = '<div title="%s" style="display: flex; align-items: center; gap: 6px; padding: 9px 16px; background: %s;">%s%s</div>' % (
            tip, T['subtle'], icon('clock', 14, T['ink3'], 2), nowrap('排队等 AI 的来信 %d 封 · 最早 %s' % (bl['n'], bl['earliest']), 12, T['ink2'], 600))
        t = t[:-len('</div>')] + foot + '</div>'  # 卡内最后一行（表格容器里）
    return block('模型熔断', '按用途 × 模型', t, link('去模型设置', 12, 'chev_r'))


def p26(H=None):
    H = H or HEALTH
    actions = row(row(icon('check_c', 14, T['ok'], 2) + nowrap('最近自检 %s' % H['checked'], 12, T['ink3']), 5) + btn('刷新', 'secondary', 'md', 'refresh'), 10)
    grid_ = '<div style="display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 20px 16px; align-items: start;">%s%s%s%s</div>' % (
        p26_sources(H), p26_queues(), p26_calls(H), p26_models())
    item = lambda k, v: row(nowrap(k, 12, T['ink3']) + nowrap(v, 12, T['ink'], 600), 6)
    foot = '<div style="display: flex; align-items: center; gap: 16px; background: #ffffff; border: 1px solid %s; border-radius: 8px; padding: 9px 14px; margin-top: auto;">%s</div>' % (T['line'], ''.join([
        row(icon('check_c', 14, T['ok'], 2) + item('worker 心跳', H['heartbeat']), 6), divider(True, 14), nowrap('宿主机存活检查通过', 12, T['ink3']), divider(True, 14),
        item('每日备份', H['backup']), divider(True, 14), item('WAL 归档', H['wal']), divider(True, 14), item('最近恢复演练', H['drill'])]))
    return BS.spage('liuyang', '系统状态', '系统状态', '后台每分钟自检，异常同时发钉钉群机器人。', actions, grid_ + foot, h=H.get('h', P26_H))


if __name__ == '__main__':
    save('SettingsModels.dc.html', p25())
    save('SettingsHealth.dc.html', p26())
    print('ok')
