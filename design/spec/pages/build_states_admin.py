# -*- coding: utf-8 -*-
"""StatesAdmin · 知识库、报表、设置状态板 K1–K26（K27–K29 为 AI 部分的补齐，D-37，v2.47 拆到 StatesAdminAI（build_states_admin_ai.py，D-38）；K19、K20 为第一阶段报表与渠道卡；K18 复用 build_audit，K19 复用 build_approval_kb_reports 的图表部件）。"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui import *
from ui import save_bar
from data import *
from as_common import *
import build_settings as BS

W = 864
WW = W * 2 + 32  # 跨两栏的宽画面


# ---------------------------------------------------------------- K2 待审核沉淀为空
def k2():
    head = '<div style="background: #ffffff; border: 1px solid %s; border-radius: 8px; padding: 0px 16px; box-shadow: %s;">%s</div>' % (
        T['line'], SHADOW_XS, tabs([('条目', None), ('素材库', None), ('待审核', 0), ('知识缺口', KB_COUNTS['知识缺口'])], '待审核'))
    box = card(empty('check_c', '没有分给你的待审核条目', 'FAQ 候选（坐席标记或系统提议）、✦ 按知识缺口起草的条目和 ✦ 上线前从历史回信起草的种子，按所属层分给审核人，分给你的会出现在这里。',
                     row(btn('查看知识缺口 %d' % KB_COUNTS['知识缺口'], 'secondary') + btn('查看已入库沉淀', 'ghost'), 8)), pad='8px 24px')
    return frame(head + box)


# ---------------------------------------------------------------- K3 报表加载中 / K4 报表无数据
def rep_filters(active=False):
    if active:
        return row(seg(['近 7 天', '本月', '自定义'], '近 7 天') + filter_chip('店铺', 'forcome.mx', True) + filter_chip('站点', '全部') + filter_chip('标签', '批发', True) +
                   link('清除筛选', 12), 8)
    return row(seg(['近 7 天', '本月', '自定义'], '近 7 天') + filter_chip('店铺', '全部') + filter_chip('站点', '全部') + filter_chip('标签') + row(spinner(14) + nowrap('正在加载 · 更新于 %s' % report_updated(), 12, T['ink3']), 6), 8)


def k3():
    """局部 1:1：筛选栏 + 指标骨架 + 两张图表骨架（整页缩略图看不清，改为局部原尺寸）。"""
    ks = grid(''.join(card(skel('55%', 10) + skel('70%', 22, 6) + skel('40%', 8), pad='12px 14px', gap=9) for _ in range(5)), 5, 10)
    ch_ = lambda: card(between(skel('120px', 12), skel('64px', 10)) + skel('100%', 150, 6), pad='14px 16px', gap=12)
    main = grid(ch_() + ch_(), 2, 12)
    return frame(rep_filters() + ks + main)


def k4():
    """局部 1:1：筛选已生效 + 指标「—」+ 主区空状态。"""
    ks = grid(''.join(kpi(k, '—', sub='所选范围无数据') for k in ['工单量', '首响中位数', 'SLA 达标率（亚马逊）', '草稿采纳率', '自动发送占比']), 5, 10)
    main = card(empty('chart', '所选范围没有数据', '近 7 天 forcome.mx 没有带「批发」标签的工单。调整时间、店铺、站点或标签后再看。',
                      row(btn('调整筛选', 'primary', 'md', 'filter') + btn('清除筛选', 'secondary'), 8), compact=True), pad='20px 24px')
    return frame(rep_filters(True) + ks + main)


# ---------------------------------------------------------------- K5 导出
EXPORT_FILE = '报表_近7天_0905-0911.xlsx'


def k5():
    """导出：服务端按当前筛选与字段权限同步生成，完成后浏览器直接下载；不留存文件、没有导出记录页。"""
    period = seg(['近 7 天', '本月', '自定义'], '近 7 天')
    left = col(cap('生成中') + row(period + btn('正在生成，约 3 秒', 'secondary', 'md', loading=True), 8) +
               row(icon('info', 14, T['ink4']) + muted('按当前筛选与你的字段权限生成；生成期间可继续浏览本页。', 12), 6, 'flex-start'), 12)
    done = toast('success', '已导出 ' + EXPORT_FILE, '已记入审计日志')
    right = col(cap('完成 · 浏览器直接下载') + row(period + btn('导出', 'secondary', 'md', 'download'), 8) + done +
                row(icon('info', 14, T['ink4']) + muted('不留存文件，没有导出记录页；需要时按当前筛选重新导出。', 12), 6, 'flex-start'), 12)
    return frame(grid(left + right, 2, 24))


# ---------------------------------------------------------------- K6 设置保存
def k6():
    cols = [('意图', 'left'), ('置信度阈值', 'left'), ('30 天采纳率', 'right'), ('样本数', 'right'), ('放开条件（当前 / 要求）', 'left'), ('自动发送', 'left')]
    r = [BS.intent_row(BS.INTENTS[0], with_mode=False), BS.intent_row(BS.INTENTS[1], with_mode=False)]
    edited = BS.intent_row(BS.INTENTS[2], with_mode=False)
    en, (e_old, e_new) = list(SEND_RULE_EDITS.items())[0]  # 未保存的修改：data.SEND_RULE_EDITS
    edited[1] = row(input_box(e_new, st='focus', width='64px', h=28, mono=True) + chip('已修改', 'warning', 10), 6)
    r.append(edited)
    t = table(cols, r, '124px 128px 72px 44px minmax(0, 1fr) 52px', dense=True, row_tones={2: 'warning'})
    bar = row(label('发送方式与阈值') + nowrap('%s 置信度阈值 %s → %s' % (en, e_old, e_new), 12, T['ink3']), 8)
    sb = save_bar(1, '%s 置信度阈值 %s → %s' % (en, e_old, e_new))
    ok = toast('success', '设置已保存', '%s置信度阈值 %s → %s，已记入审计日志（周敏 10:24）。' % (en, e_old, e_new))
    off = toast('warning', '网络已断开，暂未保存', '修改已保留在页面上。恢复连接后自动重试保存，无需手动操作。', row(spinner(12, T['ink4']) + nowrap('等待网络恢复…', 12, T['ink3']), 6))
    back = toast('neutral', '已自动重试并保存', '10:26 网络恢复后重试成功：%s阈值 %s → %s，已记入审计日志。' % (en, e_old, e_new))
    arrow = row(icon('arrow_r', 14, T['ink4']) + nowrap('网络恢复后自动重试，结果浮层提示', 11, T['ink4']), 6)
    return frame(cap('修改后 · 底部吸底保存栏') + bar + t + sb + grid(col(cap('保存成功') + ok, 8) + col(cap('断网 · 恢复后自动重试') + off + arrow + back, 8), 2, 24))


# ---------------------------------------------------------------- K7 渠道断开
def k7():
    # 横幅同 G4，用完整版写法（票 13）：店铺邮箱另写「回复进入待发队列」，积加写「已批准的动作排队」，17TRACK 写「物流轨迹暂停更新」；
    # 几个渠道同时异常时从上到下 Gmail → 163 企业邮箱 → 亚马逊 → Shopify → 积加 → 17TRACK。本图为管理员视角，有「查看渠道状态」。
    act = lambda: btn('查看渠道状态', 'secondary', 'sm')
    top = col(''.join(banner('danger', *b, action=act()) for b in (G4_BANNER_FULL, G4_BANNER_QIYE_FULL, G4_BANNER_AMAZON_FULL, G4_BANNER_JIJIA, G4_BANNER_TRACK)), 8)
    cards = grid(BS.gmail_card(err=True) + BS.qiye_card(err=True) + BS.amazon_card(err=True) + BS.jijia_card(err=True) +
                 BS.track_card('连接异常') + BS.track_card('同步延迟'), 2, 12, extra='align-items: stretch;')
    box = 'padding: 8px 12px; border: 1px solid %s; border-radius: 8px; background: #ffffff;' % T['line']
    notices = grid(''.join(col(nowrap(t, 13, T['ink'], 600) + nowrap(b, 12, T['ink3']) + nowrap('P18 · ' + o, 11, T['ink4']), 2, box)
                           for o, ns in (('积加 ERP', JIJIA_NOTICES), ('17TRACK', TRACK_NOTICES)) for t, b in ns), 2, 12)
    audits = grid(''.join(col(nowrap(a['object'] + ' · 恢复连接', 13, T['ink'], 600) + nowrap(a['summary'], 12, T['ink3']), 2, box) for a in (JIJIA_AUDIT, TRACK_AUDIT)), 2, 12)
    # P22 补充小样（票 13 D25、D27）：渠道连接异常时映射到它的适配器标「连接异常」；改适配器的下拉只列已连接的渠道，另有「人工操作清单」（资质未到位的动作逐项放量）
    from build_states_as import option_list
    jj = [[nowrap(n, 13, T['ink'], 600), BS.risk_tag(lv), row(chip(a[0], a[1], 11) + chip('连接异常', 'danger', 11, dot=True), 6)]
          for n, lv, a, b in ACTION_MAP if a and a[0].startswith('积加')]
    p22_t = table([('统一动作', 'left'), ('分级', 'left'), ('亚马逊店铺', 'left')], jj, '150px 90px minmax(0, 1fr)', py=9)
    dd = col(nowrap('退款 · 亚马逊店铺', 12, T['ink3'], 600) +
             '<div style="width: 260px; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 10px; box-shadow: %s; padding: 4px;">%s</div>' % (
                 T['line'], SHADOW_MD, option_list(['SP-API', '人工操作清单'], 'SP-API', 250)) +
             muted('选「人工操作清单」：批准后不调接口，生成人工操作清单，由执行人在平台后台办完后回填（R-AP-08）', 12, 'width: 260px;'), 6)
    # 补充小样（v2.61，合并期待办 09 验收返工）：163 企业邮箱只有发信异常——收信照常，横幅、卡片与通知按发信写，不写来信暂存；
    # Gmail 同一写法（名称换成 Gmail、指引为全域委派那句）。同一服务商有邮箱收信坏了时仍出上面「连接中断，来信暂存队列」那条
    send_notice = col(nowrap(QIYE_SEND_NOTICE[0], 13, T['ink'], 600) + text(QIYE_SEND_NOTICE[1], 12, T['ink3']) + nowrap('P18 · ' + QIYE, 11, T['ink4']), 2, box)
    send_only = col(banner('danger', *G4_BANNER_QIYE_SEND, action=act()) +
                    grid(BS.qiye_card(err='send') + col(cap('站内与钉钉通知（发给管理员、客服主管，11.4）') + send_notice, 8), 2, 12, extra='align-items: start;'), 12)
    return frame(top + cards + cap('积加、17TRACK 连接异常与恢复的站内通知（发给管理员、客服主管，11.4）') + notices + cap('P27 记录（对象 · 动作 与摘要）') + audits +
                 cap('P22 · 积加连接异常时，映射到积加的适配器标「连接异常」；改适配器的下拉只列已连接的渠道，另有「人工操作清单」') +
                 grid(p22_t + dd, 2, 16, '1fr 260px', extra='align-items: start;') +
                 cap('补充小样 · 163 企业邮箱只有发信异常（来信照常收取：横幅、卡片与通知按发信写，不写来信暂存；Gmail 同一写法）') + send_only)


# ---------------------------------------------------------------- K8 新增店铺校验
K8_H = 940


def multi_select(values):
    """多选下拉：已选项为可移除的小标签。"""
    chips = ''.join(row(nowrap(v, 12, T['ink'], 600) + icon('x', 11, T['ink4']), 4, extra='background: %s; border-radius: 6px; padding: 1px 6px;' % T['track']) for v in values)
    return '<div style="height: 32px; box-sizing: border-box; border: 1px solid %s; border-radius: 8px; background: #ffffff; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0px 10px 0px 6px;">%s%s</div>' % (
        T['line_strong'], row(chips, 4), icon('chev_d', 14, T['ink4']))


def mb_test(tone, t):
    """「测试连接」的行内结果：成功绿勾，失败红色并写原因与处理（data.QIYE_ROW_TESTS）。"""
    c, ic = (T['ok'], 'check_c') if tone == 'success' else (T['bad'], 'alert')
    return row(icon(ic, 13, c, 2) + text(t, 12, c), 4, 'flex-start')


def mb_row(addr, provider='Gmail', st='default', error=None, qiye=None):
    """进线邮箱的一行（D-28，待办 34）：地址 + 服务商（Gmail / 163 企业邮箱）+ 移除。服务商为 163 企业邮箱时下方展开一块：
    客户端授权码（只写不显：新填时为密码框，已保存时写「已保存」+「重新填写」）、IMAP 服务器与端口（默认 imap.qiye.163.com:993）、
    完整版另有 SMTP 服务器与端口（第一期实现时没有，并入合并期实现），以及「测试连接」与行内结果。
    qiye: {'code': 'new' | 'saved' | 'empty', 'test': None | 'testing' | (色调, 写法), 'smtp': bool, 'code_st': 输入框状态}"""
    top = row('<div style="flex: 1; min-width: 0px;">%s</div>' % input_box(addr, '例如 support@forcome.mx', st) +
              select_box(provider, width='132px') + icon_btn('x', size=32, title='移除这个邮箱'), 6)
    err = '<div style="display: flex; align-items: center; gap: 4px; font-size: 12px; color: %s;">%s%s</div>' % (T['bad'], icon('alert', 13, T['bad'], 2), error) if error else ''
    if not qiye:
        return col(top + err, 6)
    q = dict(QIYE_DEFAULTS, **{k: qiye[k] for k in ('imap_host', 'smtp_host', 'smtp_port') if k in qiye})
    code = qiye.get('code', 'new')
    code_hint = '不是登录密码：管理员在网易企业邮箱开启 %s与客户端登录后，为这个邮箱生成；保存后不再显示' % ('IMAP、SMTP ' if qiye.get('smtp') else 'IMAP ')
    if code == 'saved':
        code_f = field('客户端授权码', row('<div style="flex: 1; min-width: 0px;">%s</div>' % input_box('已保存', st='readonly', icon_name='lock') + link('重新填写', 12), 10), True)
    elif code == 'empty':
        code_f = field('客户端授权码', input_box(None, '粘贴客户端授权码', 'error'), True, error='请填写客户端授权码')
    else:
        code_f = field('客户端授权码', input_box('••••••••••••••••', st=qiye.get('code_st', 'default')), True, hint=code_hint)
    def srv(name, host, port, errs=(None, None), hint=None):
        he, pe = errs
        return grid(field('%s 服务器' % name, input_box(host or None, QIYE_DEFAULTS['%s_host' % name.lower()], 'error' if he else 'default'), True, error=he, hint=hint) +
                    field('端口', input_box(port, mono=True, st='error' if pe else 'default'), True, error=pe), 2, 8, '1fr 84px', extra='align-items: start;')
    servers = srv('IMAP', q['imap_host'], q['imap_port'])
    if qiye.get('smtp'):
        servers += srv('SMTP', q['smtp_host'], q['smtp_port'], qiye.get('smtp_err', (None, None)), qiye.get('smtp_hint'))
    t = qiye.get('test')
    if t == 'testing':
        test = row(btn('测试中', 'secondary', 'sm', loading=True) + nowrap('正在登录 IMAP 与 SMTP…' if qiye.get('smtp') else '正在登录并检查收件箱与「已发送」', 12, T['ink3']), 8)
    elif isinstance(t, list):  # 完整版 IMAP、SMTP 分两行写结果（票 13）
        test = row(btn('测试连接', 'secondary', 'sm') + col(''.join(mb_test(*x) for x in t), 4), 8, 'flex-start')
    else:
        test = row(btn('测试连接', 'secondary', 'sm') + (mb_test(*t) if t else nowrap('不保存也能测，用这一行当前填的内容', 12, T['ink4'])), 8, 'flex-start')
    panel_ = '<div style="border: 1px solid %s; border-radius: 8px; background: %s; padding: 10px 12px; display: flex; flex-direction: column; gap: 10px;">%s%s%s</div>' % (
        T['line'], T['subtle'], code_f, servers, test)
    return col(top + err + panel_, 6)


def mb_field(rows_html, hint='每个地址都用来识别店铺；寄到这些地址的未归属来信保存后自动归位'):
    """「进线邮箱」字段：逐行登记，末尾「添加进线邮箱」，字段下方写提示。"""
    return field('进线邮箱（可填多个，含别名）', col(rows_html + '<div style="display: flex;">%s</div>' % link('添加进线邮箱', 12, 'plus'), 8), True, hint=hint)


def k8_more():
    """K8 的补充小样（第一阶段实现时确认，10-05）：进线邮箱的提示、亚马逊店铺的平台标识、进线邮箱重复、必填项、编辑抽屉、保存结果、店铺表为空、新增时的未保存离开。"""
    amz = field('平台标识 · 亚马逊卖家 ID', input_box(None, '例如 A1FD7Q2M9XK3LC', 'error'), True, error='请填写卖家 ID')
    narrow = lambda h: '<div style="width: 400px;">%s</div>' % h  # 抽屉内容区宽 400
    hint = narrow(mb_field(mb_row('support@forcome.mx') + mb_row('ventas@forcome.mx')))
    mails = narrow(mb_field(mb_row('support@forcome.mx', st='error', error='support@forcome.mx 已是 forcome.mx 的进线邮箱') +
                            mb_row('ventas@forcome.mx') + mb_row('ventas@forcome.mx', st='error', error='ventas@forcome.mx 已经填过'), hint=None))
    # 163 企业邮箱的行（D-28，待办 34；示例为 Forcome Auto 的 amz-auto@forcome.com）
    q_new = narrow(mb_field(mb_row('amz-auto@forcome.com', QIYE, qiye={'code': 'empty'}), hint=None))
    q_saved = narrow(mb_field(mb_row('amz-auto@forcome.com', QIYE, qiye={'code': 'saved', 'test': QIYE_ROW_TESTS[0]})))
    q_testing = narrow(mb_row('amz-auto@forcome.com', QIYE, qiye={'code': 'new', 'test': 'testing'}))
    q_tests = col(''.join(mb_test(*t) for t in QIYE_ROW_TESTS), 8)
    q_full = narrow(mb_row('amz-auto@forcome.com', QIYE, qiye={'code': 'saved', 'smtp': True, 'test': QIYE_ROW_TESTS_FULL[0]}))
    # 完整版 SMTP（票 07 07-7、票 13）：按 IMAP 服务器推出；SMTP 必填、端口 1–65535，SMTP 改了要重填授权码；测试同时测 IMAP 与 SMTP，结果分两行
    (imap_hz, smtp_hz) = QIYE_SMTP_DERIVE[1]
    q_derive = narrow(mb_row('amz-auto@forcome.com', QIYE, qiye={'code': 'new', 'smtp': True, 'imap_host': imap_hz, 'smtp_host': smtp_hz,
                                                               'smtp_hint': '按 IMAP 服务器推出；手动改过就不再跟着变'}))
    q_smtp_err = narrow(mb_row('amz-auto@forcome.com', QIYE, qiye={'code': 'empty', 'smtp': True, 'smtp_host': '', 'smtp_port': '70000',
                                                                 'smtp_err': ('请填写 SMTP 服务器', '端口为 1–65535 的整数')}))
    q_tests_full = grid(''.join(col(''.join(mb_test(*x) for x in g), 4, 'padding: 8px 10px; border: 1px solid %s; border-radius: 8px; background: #ffffff;' % T['line'])
                                for g in QIYE_ROW_TESTS_FULL), 3, 8, extra='align-items: start;')
    empty_selects = grid(field('平台', select_box(st='error'), True, error='请选择平台') +
                         field('默认站点', select_box(st='error'), True, error='请选择默认站点'), 2, 12, extra='align-items: start;')
    required = empty_selects + col(''.join(row(icon('alert', 13, T['bad'], 2) + nowrap(t, 12, T['bad']), 4) for t in
                                           ('请填写店铺名', '请选择站点', '至少填写一个进线邮箱', '请填写平台标识')), 6)
    edit_head = ('<div style="background: #ffffff; border: 1px solid %s; border-radius: 12px; padding: 16px 20px 14px 20px; display: flex; gap: 12px; align-items: flex-start;">'
                 '<div style="flex: 1; display: flex; flex-direction: column; gap: 4px;"><div style="font-size: 16px; font-weight: 600; color: %s;">编辑店铺</div>'
                 '<div style="font-size: 12px; color: %s; line-height: 1.5;">保存记入审计日志；未归属队列中收件地址与新店铺进线邮箱匹配的来信自动归位。</div></div>%s</div>') % (
        T['line'], T['ink'], T['ink3'], icon('x', 16, T['ink4']))
    ok = toast('success', '店铺已保存', 'forcome.mx，已记入审计日志（刘洋 10:24）。')
    fail = toast('error', '保存失败：网络不可用', '填写的内容已保留在抽屉里。', link('立即重试', 12))
    none = card(empty('store', '还没有店铺', '新增店铺并登记进线邮箱后，来信才能识别店铺、匹配订单。', btn('新增店铺', 'secondary', 'md', 'plus')), pad='0px')
    leave = dialog('离开前保存修改？', muted('「新增店铺」填写的内容还没保存，放弃后不保留。', 13),
                   btn('继续编辑', 'secondary', st='focus') + btn('放弃修改', 'danger_outline') + btn('保存并离开', 'primary'), 460, 'warning')
    return frame(cap('进线邮箱 · 逐行登记地址与服务商（新加的行默认 Gmail），没有错误时字段下方写提示') + hint +
                 cap('亚马逊店铺 · 平台标识为空') + amz +
                 cap('进线邮箱重复 · 同一个地址填了两行、已被其他店铺占用（每个地址一条错误，写在该行下方）') + mails +
                 cap('163 企业邮箱 · 新加的行或从 Gmail 改为 163 企业邮箱：授权码必填，IMAP 服务器与端口预填默认值、可改（不同机房的地址不同）') +
                 grid(q_new + q_testing, 2, 24, extra='align-items: start;') +
                 cap('163 企业邮箱 · 已保存：授权码只写不显，写「已保存」，点「重新填写」清空后重填（不改就沿用原来的）；测试连接通过') + q_saved +
                 cap('163 企业邮箱 · 「测试连接」的行内结果（成功、授权码或客户端登录、登录 IP 限制、服务器与端口、找不到「已发送」）；测试不保存、不改连接状态') + q_tests +
                 cap('163 企业邮箱 · 完整版另有 SMTP 服务器与端口（默认 smtp.qiye.163.com:465；上面几格是第一期已实现的写法，没有 SMTP）；「测试连接」同时测 IMAP 与 SMTP 登录（不发信），结果分两行') + q_full +
                 cap('SMTP 按 IMAP 服务器推出（imap → smtp、imaphz → smtphz，端口 465）；手动改过 SMTP 的不再跟着变。已登记的 163 行上线时按 IMAP 推出 SMTP、视为已保存，不要求重填授权码') +
                 grid(q_derive + q_smtp_err, 2, 24, extra='align-items: start;') +
                 cap('完整版「测试连接」的两行结果：都正常、IMAP 正常而 SMTP 登录失败、连不上 SMTP 服务器') + q_tests_full +
                 cap('其余必填项为空：下拉没选时写占位「请选择」（未选平台时平台标识写「平台标识」）') + required +
                 cap('编辑店铺 · 抽屉标题') + edit_head +
                 cap('保存结果') + grid(ok + fail, 2, 12, extra='align-items: start;') +
                 cap('店铺表为空（生产环境上线初期）') + none +
                 cap('新增店铺时有未保存的输入就关闭（G8）') + '<div style="display: flex; justify-content: center;">%s</div>' % leave,
                 w=W, gap=10)


def k8():
    """P18「新增店铺」右侧抽屉：保存时校验全部，错误写在字段下方，保存按钮保持可点、点击后定位到第一个错误（店铺名）。
    数据来源新建时默认模拟数据（开发测试环境外部客户端默认 Fake，ADR 0009；10-05 用户确认）。下方为补充小样（k8_more）。"""
    dev = dashed_card(row(nowrap('数据来源', 12, T['ink2'], 600) + chip('仅开发测试环境', 'info', 11), 8) + row(radio('真实接口') + radio('模拟数据', True), 20) +
                      muted('生产环境不显示此项；接模拟数据时渠道卡头标「模拟数据」。', 12), '10px 12px', 8)
    body = (grid(field('平台', select_box('Shopify'), True) + field('店铺名', input_box('forcome.com', st='error'), True, error='店铺名已存在，请换一个'), 2, 12, extra='align-items: start;') +
            grid(field('站点（多选）', multi_select(['MX']), True) + field('默认站点', select_box('MX'), True, hint='无订单的来信按它归站点'), 2, 12, extra='align-items: start;') +
            mb_field(mb_row('support@forcome.mx') + mb_row('ventas@forcome.mx') + mb_row('info@forcome', st='error', error='邮箱格式不正确，例如 info@forcome.mx'), hint=None) +
            field('平台标识 · Shopify 店铺域名', input_box(None, '例如 forcome-mx.myshopify.com', 'error'), True, error='请填写店铺域名') +
            field('签名', input_box('Forcome México'), hint='回复末尾使用；只在这里维护。SLA、模板与处理说明的店铺覆盖由客服主管在对应设置页维护') + dev)
    drw = BS.drawer('新增店铺', body, btn('取消', 'secondary') + btn('保存', 'primary'), 440, '保存记入审计日志；未归属队列中收件地址与新店铺进线邮箱匹配的来信自动归位。')
    page_h = int(K8_H / 0.6)
    return col(BS.drawer_over(scaled(BS.p18(page_h), 1440, page_h, 0.6), drw, W, K8_H) + k8_more(), 0)


# ---------------------------------------------------------------- K9 放开自动发送不可用
def gate_progress(t, cur, need):
    """暂不满足（黄）：文字 + 进度条（当前 / 门槛）。"""
    pct = min(100, int(cur * 100.0 / need))
    bar = '<div style="width: 48px; flex-shrink: 0;">%s</div>' % progress(pct, 'warning', 4)
    return row(icon('alert', 14, T['warn'], 2) + nowrap(t, 12, T['warn'], 600) + bar, 6)


def gate_hard(t):
    """硬规则（灰 + 锁）：不可放开。"""
    return row(icon('lock', 14, T['ink4'], 2) + nowrap(t, 12, T['ink3']), 5)


def switch_locked():
    return row(toggle_off_disabled() + icon('lock', 12, T['ink4'], 2), 4)


def k9():
    cols = [('意图', 'left'), ('置信度阈值', 'left'), ('30 天采纳率', 'right'), ('样本数', 'right'), ('放开条件（当前 / 要求）', 'left'), ('自动发送', 'left')]
    base = [BS.intent_row(BS.INTENTS[i], with_mode=False) for i in (2, 3, 5, 4)]
    num = lambda v: int(v.rstrip('%'))
    gp = lambda it: (lambda k, cur, need, _: gate_progress('%s %s / %s' % (k, cur, need), num(cur), num(need)))(*it[5][1][0])  # 放开进度取 data.SEND_RULES
    base[1][4] = gp(BS.INTENTS[3])
    base[2][4] = gate_hard('硬规则：含高风险动作，不可放开')
    base[3][4] = gp(BS.INTENTS[4])
    t = table(cols, base, '112px 80px 120px 44px minmax(0, 1fr) 196px', dense=True, row_tones={3: 'warning'})
    arrow = '<div style="position: absolute; top: -4px; right: 120px; width: 10px; height: 10px; background: %s; transform: rotate(45deg);"></div>' % T['ink']
    tip = '<div style="position: absolute; right: 8px; top: 180px;">%s%s</div>' % (arrow, tooltip(BS.wait_why(BS.INTENTS[4][5])))  # 逐项写全部差距（v2.50）
    leg = row(gate_progress('暂不满足 · 进度', 1, 2) + divider(True, 12) + gate_hard('硬规则 · 不可放开') + divider(True, 12) +
              row(icon('check_c', 14, T['ok'], 2) + nowrap('满足，可放开', 12, T['ok'], 600), 5), 12)
    return frame(leg + '<div style="position: relative; padding-bottom: 72px;">%s%s</div>' % (t, tip))


# ---------------------------------------------------------------- K10 停用成员
CLOSED_T = ('已解决', '已关闭', '已合并')
WL_NO_PEER = '请先在成员表为其他成员分配售后负责人角色'


def handover_block(title, items, empty_text, control=None, hint=None, error=None):
    """停用弹窗里的一类待改派对象：标题 + 张数 + 编号列表 + 接手人。items: [(编号, 状态)]；为空时写明无需改派。"""
    head = row(nowrap(title, 13, T['ink'], 700) + chip('%d 张' % len(items), 'neutral' if items else 'muted', 11), 6)
    if not items:
        body = row(icon('check_c', 14, T['ok'], 2) + muted(empty_text, 12), 6)
    else:
        lst = grid(''.join(row(nowrap(no, 12, T['accent'], 600) + state(st), 6) for no, st in items), 2, 8, extra='row-gap: 6px;')
        # 没有接手人下拉的一类（随工单一并转交的审批单与清单）只写去向
        body = lst + (field('接手人', control, True, hint=hint, error=error) if control is not None else muted(hint or '', 12))
    return '<div style="border: 1px solid %s; border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;">%s%s</div>' % (T['line'], head, body)


def stop_dialog(key, ticket_ctrl=None, case_ctrl=None, case_err=None, blocked=None):
    """K10 停用成员弹窗：列出未关闭工单与进行中售后单，分别选接手人；blocked 为「改派并停用」置灰的原因。"""
    name = STAFF[key]['name']
    open_t = [t for t in TICKETS if t['owner'] == name and t['status'] not in CLOSED_T]
    tks = [(t['no'], t['status']) for t in open_t]
    cases = [(a['no'], a['status']) for a in AFTERSALES if a['owner'] == name and a['status'] == '进行中']
    # 票 07 07-3、07-4（D-33 ③④）：工单接手人只列店铺范围包含这些工单所属店铺的在职坐席与客服主管（同 I22 ③ 的说法）；
    # 他发起的审批单、指派给他的人工操作清单跟着所属工单交给工单接手人，持有的审批处理锁立即释放
    stores = [s_['name'] for s_ in STORES if any(t['store'] == s_['name'] for t in open_t)]
    aps = [(a['no'], a['status']) for a in APPROVALS if a['by'] == name and a['ticket'] in [t['no'] for t in open_t]]
    body = (muted('停用后%s不能登录，现有会话立即失效；历史记录与操作日志保留。他发起的审批单与指派给他的人工操作清单随所属工单交给工单接手人，'
                  '他持有的审批处理锁立即释放；改派与停用记入审计日志。' % name, 12) +
            handover_block('未关闭工单', tks, '没有未关闭的工单', ticket_ctrl,
                           '只列店铺范围包含 %s 的在职坐席与客服主管；编辑锁一并转给接手人，客户侧不会收到通知' % '、'.join(stores) if stores else None) +
            (handover_block('随工单一并转交的审批单', aps, '', None, '交给工单接手人；发起人记录不改，之后的回填与跟进由接手人负责') if aps else '') +
            handover_block('进行中售后单', cases, '没有进行中的售后单，无需改派', case_ctrl, '只列有该店铺范围的售后负责人；路径 B 锁给他的待确认售后单一并交给这里选的人', case_err))
    if blocked:
        foot = '<div style="flex: 1; min-width: 0px; display: flex; align-items: center; gap: 6px;">%s%s</div>' % (icon('lock', 14, T['ink4']), nowrap(blocked, 12, T['ink3'])) + \
            btn('取消', 'secondary') + btn('改派并停用', 'danger', disabled=True, reason=blocked)
    else:
        foot = btn('取消', 'secondary') + btn('改派并停用', 'danger')
    return dialog('停用成员%s？' % name, body, foot, 520, 'warning')


def k10():
    a = overlay(scaled(BS.p20(1100), 1440, 1100, 0.6), stop_dialog('liting', select_box('陈晨（坐席）')), W, 660)
    b = stop_dialog('wanglei', case_ctrl=select_box(None, '没有可选的售后负责人', 'disabled'), case_err='王磊是唯一的售后负责人，没有其他人可接手', blocked=WL_NO_PEER)
    small = '<div style="background: %s; padding: 16px; display: flex; flex-direction: column; gap: 10px; align-items: flex-start;">%s%s</div>' % (
        T['canvas'], cap('另一张小图（完整版）· 停用王磊：4 张进行中售后单，没有其他售后负责人可接手'), b)
    return col(a + small + k10_phase1(), 0)


P1_STOP_NOTE = '停用后%s不能登录，现有会话立即失效；历史记录与操作日志保留。改派与停用记入审计日志。'
P1_SCOPE_FOOT = '请先在成员表为其他售后负责人加上该店铺的数据范围'


def stop_dialog_p1(key, controls, blocked=None):
    """第一阶段的停用弹窗（PRD P20「第一阶段」：只检查进行中售后单）：没有「未关闭工单」区块，说明句不写审批单。
    controls: [(标签, 下拉, 提示, 报错)]——平时一个「接手人」；没有一人覆盖全部店铺、但每个店铺各有人可接时按店铺各一个。"""
    name = STAFF[key]['name']
    cases = [(a['no'], a['status']) for a in AFTERSALES if a['owner'] == name and a['status'] == '进行中']
    head = row(nowrap('进行中售后单', 13, T['ink'], 700) + chip('%d 张' % len(cases), 'neutral', 11), 6)
    lst = grid(''.join(row(nowrap(no, 12, T['accent'], 600) + state(st), 6) for no, st in cases), 2, 8, extra='row-gap: 6px;')
    fields = ''.join(field(lbl, ctrl, True, hint=hint, error=err) for lbl, ctrl, hint, err in controls)
    block = '<div style="border: 1px solid %s; border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;">%s%s%s</div>' % (T['line'], head, lst, fields)
    body = muted(P1_STOP_NOTE % name, 12) + block
    if blocked:
        foot = '<div style="flex: 1; min-width: 0px; display: flex; align-items: center; gap: 6px;">%s%s</div>' % (icon('lock', 14, T['ink4']), nowrap(blocked, 12, T['ink3'])) + \
            btn('取消', 'secondary') + btn('改派并停用', 'danger', disabled=True, reason=blocked)
    else:
        foot = btn('取消', 'secondary') + btn('改派并停用', 'danger')
    return dialog('停用成员%s？' % name, body, foot, 520, 'warning')


def k10_phase1():
    """K10 第一阶段补充小样（待办 23，协调者 2026-10-14 决定 Q1–Q4）：只检查进行中售后单；一个「接手人」下拉，候选为店铺范围覆盖这些单
    全部店铺的在职售后负责人（去掉被停用的人），只有没有一人覆盖全部店铺、但每个店铺各有人可接时才按店铺分组；不可用的两种写法；
    P20 行尾「更多」与停用结果浮层。示例假设赵倩、陈晨另被分配了售后负责人角色。"""
    hint = '只列有该店铺范围的售后负责人'
    no_one = '没有可选的售后负责人'
    ok = stop_dialog_p1('wanglei', [('接手人', select_box('赵倩（售后负责人）'), hint, None)])
    only = stop_dialog_p1('wanglei', [('接手人', select_box(None, no_one, 'disabled'), None, '王磊是唯一的售后负责人，没有其他人可接手')], WL_NO_PEER)
    scope = stop_dialog_p1('wanglei', [('接手人', select_box(None, no_one, 'disabled'), None, '其他售后负责人都没有 Forcome Auto 的数据范围')], P1_SCOPE_FOOT)
    split = stop_dialog_p1('wanglei', [('接手人 · Forcome Auto', select_box('赵倩（售后负责人）'), None, None),
                                       ('接手人 · Forcome Direct', select_box('陈晨（售后负责人）'), hint, None)])
    item = lambda t, ic, tone=None: (t, ic, tone)
    menus = row(col(nowrap('在职成员', 12, T['ink3']) + menu([item('停用', 'x_c', 'danger')], 140), 6) +
                col(nowrap('已停用的成员', 12, T['ink3']) + row(menu([item('停用', 'x_c', 'muted')], 140) + tooltip('这位成员已停用'), 8, 'flex-start'), 6) +
                col(nowrap('当前登录的管理员自己', 12, T['ink3']) + row(menu([item('停用', 'x_c', 'muted')], 140) + tooltip('不能停用自己'), 8, 'flex-start'), 6) +
                col(nowrap('最后一位在职管理员', 12, T['ink3']) + row(menu([item('停用', 'x_c', 'muted')], 140) + tooltip('至少要有一位在职的管理员'), 8, 'flex-start'), 6), 20, 'flex-start', wrap=True)
    done = toast('success', '已停用 王磊', '4 张售后单已改派给 赵倩，已记入审计日志。')
    done_none = toast('success', '已停用 李婷', '已记入审计日志。')
    failed = toast('error', '停用失败：网络连接已断开', None, link('立即重试', 12))
    stale = toast('error', '停用失败：数据已被他人修改', '已刷新为最新内容，请核对后再操作。')
    return '<div style="background: %s; padding: 16px; display: flex; flex-direction: column; gap: 10px; align-items: flex-start;">%s</div>' % (T['canvas'], (
        cap('第一阶段补充小样（待办 23，协调者 2026-10-14 决定）：第一阶段只检查进行中售后单——没有「未关闭工单」区块，说明句不写审批单；示例假设赵倩、陈晨也是售后负责人') +
        cap('① 有人可接：一个「接手人」下拉，只列店铺范围覆盖这些单全部店铺的在职售后负责人（不含被停用的人），选好后「改派并停用」') + ok +
        cap('② 没有其他售后负责人：下拉置灰，字段下写原因，「改派并停用」置灰、底部写怎么办（被停用的人自己不是售后负责人、又没有一位在职售后负责人时，字段下写「没有在职的售后负责人可接手」）') + only +
        cap('③ 有别的售后负责人，但都没有这些单的店铺范围：字段下写缺哪些店铺（用「、」连接），底部写怎么办') + scope +
        cap('④ 没有一人覆盖全部店铺、但每个店铺各有人可接：按店铺各一个下拉「接手人 · 店铺名」，每个只列有该店铺范围的') + split +
        cap('⑤ P20 成员行尾「更多」：只有「停用」（危险色）；不可用时禁用并悬停写原因') + menus +
        cap('⑥ 停用成功（有改派的写给了谁；没有进行中售后单的只写「已记入审计日志。」）；失败照 G5 给「立即重试」；成员或他的单刚被别人改过（G7，含弹窗打开后又登记给他的新单）弹窗按最新的刷新、已选的接手人清空，成员表也刷新（浮层同 S15 的写法）') +
        row(done + done_none, 12, 'flex-start') + row(failed + stale, 12, 'flex-start')))

# ---------------------------------------------------------------- K11 素材库
def kb_tabs(active):
    return tabs([('条目', None), ('素材库', None), ('待审核', KB_COUNTS['待审核']), ('知识缺口', KB_COUNTS['知识缺口'])], active)


# 素材示意图（K11、K14 用真实缩略图、不用占位图，AI-D19，v2.46）：IMG-V2-014 与 P02 草稿内嵌的同一张（build_inbox.FILTER_SVG），其余三张同一画法
_SVG_C = {'bg': T['line2'], 's': T['ink3'], 'l': T['ink4'], 'a': T['accent'], 'i': T['info']}
ASSET_SVG = {
    'IMG-V2-009': ('<svg width="100" height="68" viewBox="0 0 112 76" fill="none" stroke-linecap="round" stroke-linejoin="round">'
                   '<rect x="8" y="28" width="40" height="20" rx="5" fill="%(bg)s" stroke="%(s)s" stroke-width="1.6"></rect>'
                   '<path d="M48 32h8v12h-8" stroke="%(s)s" stroke-width="1.6"></path><path d="M56 38h6" stroke="%(s)s" stroke-width="1.6"></path>'
                   '<path d="M66 38h12" stroke="%(a)s" stroke-width="2"></path><path d="M72 32l6 6-6 6" stroke="%(a)s" stroke-width="2"></path>'
                   '<rect x="84" y="30" width="22" height="16" rx="8" fill="#ffffff" stroke="%(s)s" stroke-width="1.6"></rect>'
                   '<path d="M89 38h4M97 38h4" stroke="%(i)s" stroke-width="1.4"></path><path d="M93 35l2 6 2-6" stroke="%(i)s" stroke-width="1.4"></path>'
                   '</svg>') % _SVG_C,
    'IMG-V2-017': ('<svg width="100" height="68" viewBox="0 0 112 76" fill="none" stroke-linecap="round" stroke-linejoin="round">'
                   '<rect x="14" y="16" width="34" height="46" rx="8" fill="%(bg)s" stroke="%(s)s" stroke-width="1.6"></rect>'
                   '<path d="M24 26l7-5 7 5" stroke="%(a)s" stroke-width="2"></path>'
                   '<path d="M54 39h12" stroke="%(a)s" stroke-width="2"></path><path d="M60 33l6 6-6 6" stroke="%(a)s" stroke-width="2"></path>'
                   '<rect x="72" y="12" width="28" height="54" rx="8" fill="#ffffff" stroke="%(s)s" stroke-width="1.6"></rect>'
                   '<path d="M79 22l7-5 7 5" stroke="%(a)s" stroke-width="2"></path><path d="M78 44h16" stroke="%(l)s" stroke-width="1.4"></path>'
                   '<path d="M102 30l4-3M102 36h5M102 42l4 3" stroke="%(i)s" stroke-width="1.4"></path>'
                   '</svg>') % _SVG_C,
    'IMG-V2-021': ('<svg width="100" height="68" viewBox="0 0 112 76" fill="none" stroke-linecap="round" stroke-linejoin="round">'
                   '<path d="M8 60c10 0 14-6 18-14s10-14 22-14" stroke="%(s)s" stroke-width="5"></path>'
                   '<path d="M8 60c10 0 14-6 18-14s10-14 22-14" stroke="%(bg)s" stroke-width="2.6"></path>'
                   '<rect x="48" y="26" width="12" height="12" rx="2" fill="%(bg)s" stroke="%(s)s" stroke-width="1.6"></rect>'
                   '<path d="M64 32h12" stroke="%(a)s" stroke-width="2"></path><path d="M70 26l6 6-6 6" stroke="%(a)s" stroke-width="2"></path>'
                   '<rect x="80" y="20" width="26" height="24" rx="4" fill="#ffffff" stroke="%(s)s" stroke-width="1.6"></rect>'
                   '<rect x="88" y="44" width="10" height="6" rx="2" fill="#ffffff" stroke="%(i)s" stroke-width="1.4"></rect>'
                   '<path d="M86 28h14" stroke="%(l)s" stroke-width="1.4"></path>'
                   '</svg>') % _SVG_C,
}


def asset_thumb(code, w=120, h=76):
    import build_inbox
    svg = build_inbox.FILTER_SVG if code == 'IMG-V2-014' else ASSET_SVG[code]
    sh = min(68, h - 10)  # 按缩略图高度缩放，不被裁切
    svg = svg.replace('width="100" height="68"', 'width="%d" height="%d"' % (round(sh * 100 / 68), sh), 1)
    return '<div style="width: %dpx; height: %dpx; flex-shrink: 0; box-sizing: border-box; border-radius: 6px; background: %s; border: 1px solid %s; display: flex; align-items: center; justify-content: center; overflow: hidden;">%s</div>' % (
        w, h, T['subtle'], T['line'], svg)


def k11():
    items = KB_ASSETS  # 素材与纯文字步骤：data.KB_ASSETS
    cells = ''
    for name, code, hits, steps in items:
        pic = '<div style="flex: 1; min-width: 0px; display: flex; flex-direction: column; gap: 6px;">%s%s%s</div>' % (
            asset_thumb(code, 152, 80), row(chip('图文版', 'accent', 10) + nowrap('邮件', 11, T['ink3']), 6), nowrap('%s · %d 步 · 已定稿' % (code, len(steps)), 11, T['ink4']))
        body_ = '<br>'.join('%d. %s' % (i + 1, s) for i, s in enumerate(steps))
        txt = '<div style="flex: 1; min-width: 0px; display: flex; flex-direction: column; gap: 6px;"><div style="min-height: 80px; box-sizing: border-box; border: 1px dashed %s; border-radius: 6px; padding: 7px 9px; font-size: 11px; line-height: 1.45; color: %s;">%s</div>%s%s</div>' % (
            T['line_strong'], T['ink3'], body_, row(chip('纯文字版', 'neutral', 10) + nowrap('亚马逊', 11, T['ink3']), 6), nowrap('与图文版同步更新', 11, T['ink4']))
        cells += card(between(nowrap(name, 13, T['ink'], 700), nowrap('近 30 天引用 %d 次' % hits, 11, T['ink3'])) + row(pic + txt, 10, 'flex-start'), pad='12px 14px', gap=10)
    head = between(kb_tabs('素材库'), row(search_box('搜索素材名称或编号', '200px') + btn('上传素材', 'primary', 'sm', 'upload'), 8))
    note = row(icon('info', 14, T['ink4']) + nowrap('同一内容成对保存：邮件用图文版，亚马逊站内信用纯文字版（R-CC）。草稿只能插入这里的图片。', 12, T['ink3']), 6)
    return frame(head + note + grid(cells, 2, 12), bg='#ffffff', pad='16px 20px')


# ---------------------------------------------------------------- K12 待审核沉淀 + 审核抽屉
def ai_stamp_kb(label_, meta):
    """✦ 起草标注（同 inbox_parts.ai_stamp，R-AI-01）。"""
    return ('<div style="display: inline-flex; align-items: center; gap: 4px; font-size: 11px; white-space: nowrap;">'
            '<span style="color: %s; font-weight: 700;">✦</span><span style="color: %s; font-weight: 600;">%s</span><span style="color: %s;">· %s</span></div>') % (
        T['accent'], T['ink3'], label_, T['ink4'], meta)


def k12():
    import build_approval_kb_reports as P
    cands = [(q, tag, ref, who, i == 0) for i, (q, tag, ref, who) in enumerate(KB_REVIEW)]  # data.KB_REVIEW，选中第一条
    lst = ''
    for q, tag, ref, who, on in cands:
        lst += '<div style="padding: 10px 12px; border-bottom: 1px solid %s; background: %s; %s display: flex; flex-direction: column; gap: 4px;">%s%s</div>' % (
            T['line2'], T['accent_bg'] if on else '#ffffff', 'box-shadow: inset 3px 0 0 %s;' % T['accent'] if on else '', text(q, 13, T['ink'], 600),
            row(P.review_tag(tag) + ellipsis(ref, 12, T['accent'], 600) + nowrap(who, 12, T['ink3']), 8))
    left = '<div style="width: 300px; flex-shrink: 0; border: 1px solid %s; border-radius: 8px; overflow: hidden; background: #ffffff;">%s</div>' % (T['line'], lst)
    drawer = card(
        between(row(text('审核', 14, T['ink'], 700) + chip('FAQ 候选', 'neutral', 10), 8), icon('x', 16, T['ink3'])) +
        kv('来源工单', row(nowrap('T-20260904-0098', 12, T['accent'], 600) + state('已解决'), 6)) + kv('提交人', '李婷 · 09-10 09:05') +
        col(label('问题') + text('充电线插上没反应怎么办？', 13, T['ink']), 4) +
        col(row(label('答案') + ai_stamp_kb('AI 起草', '09-10 09:06 · 依据 李婷发出的回复'), 8) + text('先换一个 12V 插座并检查点烟器保险丝；仍不充电时换用其他 USB-C 线测试。其他线能充说明原装线故障，按保修寄新线。', 13, T['ink2']), 4) +
        grid(field('归入', select_box('沉淀问答')) + field('适用店铺', select_box('全部店铺')) + field('语言', select_box('英 · 西')) + field('渠道', select_box('全部')) +
             field('适用意图 ✦', select_box('产品故障与使用问题'), hint='AI 预填，请确认') + field('负责人', select_box('赵倩')) +
             field('有效期', input_box('2027-09-10', width='100%', h=32)), 2, 10) +
        field('退回原因', textarea_box(None, '写明需要补充或修改的地方', 'error', 52, '0 / 200'), True, error='退回需要填写原因') +
        between(muted('通过（或改后通过）后进入检索；有效期默认 1 年。', 11), row(btn('退回', 'danger_outline', 'sm') + btn('通过', 'primary', 'sm', 'check'), 6)),
        pad='14px 16px', gap=10)
    body = '<div style="display: flex; gap: 14px; align-items: flex-start;">%s<div style="flex: 1; min-width: 0px;">%s</div></div>' % (left, drawer)
    return frame(kb_tabs('待审核') + body, bg='#ffffff', pad='16px 20px') + k12_more()


def k12_more():
    """K12 补充小样（v2.50）：② 来源「建议修改」的「现有 vs 建议」对照（R-KB-02）；③ 审核人改了正文，主按钮变「改后通过」（R-KB-03）。"""
    add = lambda t: '<span style="background: %s; color: %s; border-radius: 3px; padding: 0px 2px;">%s</span>' % (T['accent_bg'], T['accent_ink'], t)
    rm = lambda t: '<span style="color: %s; text-decoration: line-through;">%s</span>' % (T['ink4'], t)
    base = '车载 12V 点烟器插座通用，功率不超过 120W；线长 5 米。'
    old_ = base + rm('不适用于 24V 货车插座以外的情况请咨询客服。')
    new_ = base + add('不适用于 24V 货车与房车插座：接入会烧保险丝，请改用 12V 转接头。')
    box = lambda h, bg: '<div style="border: 1px solid %s; background: %s; border-radius: 8px; padding: 8px 10px; font-size: 13px; line-height: 1.6; color: %s;">%s</div>' % (T['line'], bg, T['ink2'], h)
    two = grid(col(row(nowrap('现有', 12, T['ink2'], 700) + nowrap('V2 规格与兼容车型 · v3 · 赵倩', 12, T['ink4']), 6) + box(old_, T['subtle']), 4) +
               col(row(nowrap('建议', 12, T['ink2'], 700) + ai_stamp_kb('AI 起草', '09-14 09:31 · 依据 FAQ 候选 T-20260908-0112'), 6) + box(new_, '#ffffff'), 4), 2, 12, extra='align-items: start;')
    sug = card(between(row(text('审核', 14, T['ink'], 700) + chip('建议修改', 'neutral', 10), 8), icon('x', 16, T['ink3'])) +
               muted('AI 起草的条目与已有条目相近，合并为对已有条目的修改建议，不新建；改动处高亮（新增浅底、删去的删除线）。', 12) + two +
               between(muted('通过后改的是原条目「V2 规格与兼容车型」，版本 v3 → v4。', 11), row(btn('退回', 'danger_outline', 'sm') + btn('通过', 'primary', 'sm', 'check'), 6)),
               pad='14px 16px', gap=10)
    edited_ = card(col(row(label('答案') + ai_stamp_kb('AI 起草', '09-10 09:06 · 依据 李婷发出的回复') + chip('已改动', 'warning', 10, 'edit'), 8) +
                       textarea_box('先换一个 12V 插座并检查点烟器保险丝（10A）；仍不充电时换用其他 USB-C 线测试。其他线能充说明原装线故障，按保修寄新线。', st='focus', h=64), 4) +
                   between(muted('正文改过后，主按钮由「通过」变为「改后通过」；记入审计，保留 AI 原稿。', 11), row(btn('退回', 'danger_outline', 'sm') + btn('改后通过', 'primary', 'sm', 'check'), 6)),
                   pad='14px 16px', gap=10)
    return frame(cap('② 来源「建议修改」（演示时刻之后 09-14）：抽屉上方「现有 vs 建议」两栏对照，通过后改原条目、版本加 1') + sug +
                 cap('③ 审核人在抽屉里直接改了正文（同 ① 的 FAQ 候选）：主按钮变「改后通过」') + edited_, bg='#ffffff', pad='16px 20px', gap=10)


# ---------------------------------------------------------------- K13 知识缺口
def k13():
    import build_approval_kb_reports as P  # 聚类口径与 P16 摘要卡共用 data.KB_GAP_CLUSTERS；色调取 P.GAP_TONE
    out = ''
    for i, (name, site, lang, qs) in enumerate(KB_GAP_CLUSTERS):
        head = between(row(text(name, 13, T['ink'], 700) + nowrap('×%d' % len(qs), 13, T['ink2'], 700) + chip('%s · %s' % (site, lang), 'neutral', 10) + P.gap_state(name), 8),
                       row(link('关联已有条目', 12) + link('无需处理', 12) + P.gap_btn(name), 10))
        lines = ''.join('<div style="display: grid; grid-template-columns: minmax(0, 1fr) 128px 150px 40px; gap: 12px; align-items: center; padding: 6px 0px 6px 12px; border-top: 1px solid %s;">%s%s%s%s</div>' % (
            T['line2'], ellipsis(q, 12, T['ink2']), nowrap(src, 12, T['accent'], 600), '<div>%s</div>' % chip(r, P.GAP_TONE[r], 10), nowrap(d, 12, T['ink3'])) for q, src, r, d in qs)
        draft = ''
        if i == 0:
            draft = '<div style="display: flex; flex-direction: column; gap: 4px; background: #faf9ff; border: 1px solid %s; border-radius: 8px; padding: 8px 10px;">%s%s</div>' % (
                T['accent_line'], row(ai_badge('已自动起草', 10) + nowrap(AI_MADE['K13_draft'], 12, T['ink3']) + nowrap('政策规则 · Forcome Direct（MX）· 西语 · 待客服主管审核后生效', 12, T['ink4']), 8),
                text('锂电池随机寄往墨西哥只能走陆运或海运，不能空运；补发电池预计 10–15 个工作日送达，清关期间不可加急。', 12, T['ink2']))
        out += '<div style="border: 1px solid %s; border-radius: 8px; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px;">%s%s%s</div>' % (T['line'], head, lines, draft)
    n = sum(len(c[3]) for c in KB_GAP_CLUSTERS)
    note = row(icon('info', 14, T['ink4']) + text('上周 %d 个缺口按问题聚成 %d 类，%s 聚类后都已 ✦ 自动起草。来源：转人工（无法识别意图、检查不通过且置信度极低、坐席选「AI 知识不足」）、拒绝或抽检原因为知识错误、置信度低于 60%% 的草稿、修改被归为改事实。'
                                                  '每周一 09:30 聚类，系统为新出现的簇自动 ✦ 起草（按簇内来信数从多到少，每周最多 10 条）；已有草稿的点「重新起草」，新草稿替换待审核里的旧草稿。' % (n, len(KB_GAP_CLUSTERS), KB_GAP_DRAFT_AT), 12, T['ink3']), 6, 'flex-start')
    return frame(kb_tabs('知识缺口') + note + out, bg='#ffffff', pad='16px 20px') + k13_over()


def k13_over():
    """K13 ②（演示时刻之后 09-14 周一 10:28）：新增 12 类，已自动起草前 10 类，超出每周上限的 2 类按钮「✦ AI 起草条目」。"""
    o = KB_GAP_OVER
    head = row(icon('info', 14, T['ink4']) + text('%s 聚类 · 新增 %d 类 · 已自动起草前 %d 类（每周最多 10 条）' % (o['at'], o['new'], o['drafted']), 12, T['ink2'], 600), 6)
    rows_ = ''.join('<div style="border: 1px solid %s; border-radius: 8px; padding: 10px 12px;">%s</div>' % (T['line'], between(
        row(text(nm, 13, T['ink'], 700) + nowrap('×%d' % k, 13, T['ink2'], 700) + chip('%s · %s' % (site, lang), 'neutral', 10) + nowrap('最近 %s' % d, 12, T['ink3']), 8),
        row(link('关联已有条目', 12) + link('无需处理', 12) + btn('✦ AI 起草条目', 'accent_outline', 'sm'), 10))) for nm, site, lang, k, d in o['over'])
    more = row(icon('chev_r', 12, T['ink4'], 2) + nowrap('其余 %d 类已自动起草 · 待审核（按钮「重新起草」）' % o['drafted'], 12, T['ink3']), 4)
    return frame(cap('② 演示时刻之后（09-14 周一 %s）：超出每周上限、还没有草稿的 2 类，按钮「✦ AI 起草条目」（草稿进入待审核，审核后生效）' % o['view']) + head + rows_ + more,
                 bg='#ffffff', pad='16px 20px', gap=10)


# ---------------------------------------------------------------- K14 素材库选择器
def k14():
    import build_inbox
    names = {code: name for name, code, _, _ in KB_ASSETS}  # 素材名取 data.KB_ASSETS；按本工单推荐的顺序，选中 IMG-V2-014
    picks = [(c, names[c], c == 'IMG-V2-014') for c in ('IMG-V2-014', 'IMG-V2-017', 'IMG-V2-021', 'IMG-V2-009')]
    cells = ''.join('<div title="%s" style="min-width: 0px; border: 1.5px solid %s; background: %s; border-radius: 8px; padding: 6px; display: flex; flex-direction: column; gap: 5px;">%s%s%s</div>' % (
        name, T['accent'] if on else T['line'], T['accent_bg'] if on else '#ffffff', asset_thumb(code, 104, 62).replace('width: 104px;', 'width: 100%; box-sizing: border-box;'),
        ellipsis(name, 12, T['ink'], 600), nowrap(code, 11, T['ink4'])) for code, name, on in picks)
    body = search_box('搜索素材', '100%') + row(nowrap('按本工单推荐', 12, T['ink3']) + cat('产品故障与使用问题') + cat('吸力下降'), 6) + grid(cells, 4, 8) + \
        row(icon('lock', 13, T['ink4']) + nowrap('只能插入素材库图片；需要新图请联系知识库负责人上传。', 12, T['ink3']), 6)
    dlg = dialog('插入图片', body, btn('取消', 'secondary') + btn('插入 IMG-V2-014', 'primary', 'md', 'image'), 520)
    return overlay(scaled(build_inbox.p02(), 1440, 900, 0.6), dlg, W, 540)


# ---------------------------------------------------------------- K15–K17、K21 设置页的非默认页签
def k15():
    dlg = dialog('关闭风险信号「高价值」？', muted('关闭后，订单或累计消费超过 $300 的来信不再转人工，可能自动发送；近 30 天约少转人工 %d 封。'
                                             '超过 $300 的审批项仍一律走主管审批，不随这里变。修改记入审计日志，保存后生效。' % RISK_OFF_IMPACT['高价值'], 13),
                 btn('取消', 'secondary', st='focus') + btn('关闭', 'primary'), 440, 'warning')
    return frame(BS.rule_tabs('风险信号') + BS.p19_risk() +
                 cap('补充小样（v2.50）· 关闭「高价值」或改阈值的二次确认：写明超过 $300 的审批项仍一律走主管审批') +
                 '<div style="display: flex; justify-content: center;">%s</div>' % dlg, gap=14)


def k16():
    return frame(BS.rule_tabs('渠道内容能力') + BS.p19_content_cap(), gap=14) + k16_add()


def k16_add():
    """补充小样（AI-D27 / G15，v2.46，D-37）：「添加域名」在白名单下方行内输入，格式错误与重复时行内报错，不开抽屉。"""
    def st(v, err):
        inp = row(input_box(v, st='error', width='240px') + btn('添加', 'primary', 'sm') + btn('取消', 'ghost', 'sm'), 8)
        e = row(icon('alert', 13, T['bad'], 2) + nowrap(err, 12, T['bad']), 4)
        return card(nowrap('链接白名单 · 添加域名', 13, T['ink'], 600) + col(inp + e, 6), pad='14px 16px', gap=10)
    return col(cap('补充小样 · 点「添加域名」在白名单下方出现一行输入，回车或「添加」保存并记审计；格式错误或重复时行内报错') +
               grid(st('forcome.com/support', '请只填域名，例如 forcome.com') + st('ups.com', 'ups.com 已在白名单里'), 2, 12), 8)


def k17():
    full = frame(BS.team_tabs('角色权限') + BS.perm_matrix(), w=WW, gap=14)
    return col(full + k17_lang() + k17_more(), 16)


def k17_lang():
    """完整版补充小样（票 07 07-10，D-33 ⑩）：「语言」在成员抽屉里改，记审计；抽屉的角色只有 5 个，任何阶段都不分配生产厂对接人（只在 P24 维护）。"""
    s = STAFF['liting']
    langs = grid(''.join(checkbox(l, l in s['lang'] or l == 'FR') for l in ('EN', 'ES', 'FR', 'DE')), 4, 12)
    body = (field('成员', input_box('%s · %s' % (s['name'], s['email']), st='readonly')) +
            field('语言', langs, hint='坐席能处理的来信语言（成员表「语言」列）；不是坐席的成员不填'))
    drw = BS.drawer('编辑成员', body, btn('取消', 'secondary') + btn('保存', 'primary'), 440, '保存记入审计日志（修改语言，写前后值）。')
    ok = toast('success', '设置已保存', '李婷 语言：EN · ES → EN · ES · FR，已记入审计日志（刘洋 10:24）。')
    return frame(cap('完整版补充小样 · 点成员行的「语言」格打开成员抽屉修改，保存记审计；角色与数据范围仍在格子里改（K6）') +
                 grid(drw + col(ok, 0), 2, 24, extra='align-items: start;'), w=WW, gap=10)


# ---------------------------------------------------------------- K17 补充小样：P20 第一阶段的格内修改、吸底保存栏与「从钉钉添加」（待办 06）
P20_COLS = [('成员', 'left'), ('钉钉部门', 'left'), ('角色', 'left'), ('数据范围', 'left'), ('状态', 'left'), ('最近登录', 'left'), ('', 'right')]
P20_TPL = 'minmax(0, 1fr) 150px 190px 110px 90px 110px 28px'
LAST_ROLE = '至少保留一个角色；不再需要的成员请停用'
SCOPE_ALL = '全部店铺（含以后新增的）'
STORE_NAMES = [s['name'] for s in STORES]


def p20_cell(content, edited_=False, error=None):
    """可改的格子：改过的在内容旁标「已修改」（放不下时换行），保存时的报错写在下方。"""
    top = row(content + (BS.edited_tag() if edited_ else ''), 6, wrap=True, extra='row-gap: 4px;')
    return col(top + (err_line(error) if error else ''), 4) if error else top


def p20_row(key, roles=None, scope=None, status='已启用', role_edit=False, scope_edit=False, role_err=None, scope_err=None):
    """成员表的一行（同 BS.member_table(lang=False)）；roles、scope 可换成修改后的样子，并标「已修改」或报错。"""
    s = STAFF[key]
    who_ = row(avatar(s['avatar'], AV_TONE.get(s['role'], 'green'), 28) + col(nowrap(s['name'] + ('（我）' if key == 'liuyang' else ''), 13, T['ink'], 700) + nowrap(s['email'], 12, T['ink4']), 1), 10)
    roles_ = ''.join(cat(r) for r in (roles or [s['role']]))
    scope_ = nowrap(scope or s['stores'], 13, T['ink2'])
    return [who_, nowrap(s['dept'], 13, T['ink2']), p20_cell(roles_, role_edit, role_err), p20_cell(scope_, scope_edit, scope_err),
            state(status), nowrap(s['last_login'], 13, T['ink2']), icon_btn('more', size=24)]


def p20_rows(rows, row_tones=None):
    return table(P20_COLS, rows, P20_TPL, py=11, row_tones=row_tones)


def check_menu(items, width=176):
    """勾选列表（DropdownMenu 的勾选项）：items: [(文字, 勾选, 禁用)]"""
    out = ''
    for t, on, off in items:
        out += '<div style="padding: 7px 10px; border-radius: 6px;">%s</div>' % checkbox(t, on, off)
    return '<div style="width: %dpx; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 12px; box-shadow: %s; padding: 5px;">%s</div>' % (width, T['line'], SHADOW_MD, out)


def scope_popover(some=True, chosen=('Forcome Direct',), width=240):
    """「数据范围」的浮层：全部店铺 / 指定店铺；选指定店铺时下方勾选店铺（列全部店铺）。"""
    stores = ''.join('<div>%s</div>' % checkbox(n, n in chosen) for n in STORE_NAMES) if some else ''
    lst = '<div style="margin-left: 24px; padding-left: 12px; border-left: 1px solid %s; display: flex; flex-direction: column; gap: 7px;">%s</div>' % (T['line'], stores) if some else ''
    return '<div style="width: %dpx; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 12px; box-shadow: %s; padding: 12px; display: flex; flex-direction: column; gap: 8px;">%s%s%s</div>' % (
        width, T['line'], SHADOW_MD, radio(SCOPE_ALL, not some), radio('指定店铺', some), lst)


def err_line(t):
    return row(icon('alert', 13, T['bad'], 2) + nowrap(t, 12, T['bad']), 4)


def candidate_list(items, search='', empty_text=None, width=400):
    """「从钉钉添加」的成员下拉：上方搜索框，列钉钉通讯录里在职、还没分配角色的人（姓名 · 钉钉部门 · 邮箱）。"""
    box = '<div style="height: 36px; display: flex; align-items: center; gap: 8px; padding: 0px 12px; border-bottom: 1px solid %s;">%s%s</div>' % (
        T['line'], icon('search', 15, T['ink4']), nowrap(search or '搜索姓名或邮箱', 13, T['ink'] if search else T['ink5']))
    if empty_text:
        lst = '<div style="padding: 7px 10px; font-size: 12px; color: %s;">%s</div>' % (T['ink3'], empty_text)
    else:
        lst = ''.join('<div style="padding: 7px 10px; border-radius: 6px; display: flex; flex-direction: column;%s">%s%s</div>' % (
            ' background: %s;' % T['hover'] if i == 0 else '', nowrap(n, 13, T['ink2'], 600), nowrap(sub, 12, T['ink3'])) for i, (n, sub) in enumerate(items))
    return '<div style="width: %dpx; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 12px; box-shadow: %s;">%s<div style="padding: 5px;">%s</div></div>' % (
        width, T['line'], SHADOW_MD, box, lst)


def p20_candidates():
    """钉钉通讯录里在职、还没分配角色的人：新入职的（data.DINGTALK_NEWCOMERS）与两家生产厂负责人，按姓名排序。"""
    heads = [(STAFF[k]['name'], STAFF[k]['factory'], None) for k in ('liucz', 'zhoucz')]
    news = [(n['name'], n['dept'], n['email']) for n in DINGTALK_NEWCOMERS]
    order = {'刘厂长': 0, '吴桐': 1, '周厂长': 2}  # 姓名的拼音顺序（liu · wu · zhou）
    people = sorted(heads + news, key=lambda p: order.get(p[0], 9))
    return [(n, ' · '.join(x for x in (dept, mail) if x)) for n, dept, mail in people]


def add_drawer(errors=False):
    """「从钉钉添加成员」右侧抽屉（K8 同款，宽 440）：成员、角色、数据范围都必填；保存时一次报全并定位到第一个。"""
    roles_ = grid(''.join(checkbox(r) for r in ('坐席', '客服主管', '售后负责人', '知识库负责人', '管理员')), 3, 12, extra='row-gap: 8px;')
    body = (field('成员', select_box(st='error' if errors else 'default'), True, error='请选择成员' if errors else None) +
            field('角色', roles_, True, hint='可多选，权限取并集', error='请至少选择一个角色' if errors else None) +
            field('数据范围', col(radio(SCOPE_ALL) + radio('指定店铺'), 8), True, error='请选择数据范围' if errors else None))
    return BS.drawer('从钉钉添加成员', body, btn('取消', 'secondary') + btn('保存', 'primary'), 440,
                     '从钉钉通讯录选人并分配角色与店铺数据范围，分配后才能登录；保存记入审计日志。')


def k17_more():
    """K17 的补充小样（P20 第一阶段实现时确认，待办 06，10-06 用户确认）：格内修改角色与数据范围、改过的格与吸底保存栏（K6）、
    保存结果与断网、保存时的报错、已停用的成员、并发（G7）、离开（G8）、「从钉钉添加」抽屉与成员下拉、添加结果。"""
    zq = STAFF['zhaoqian']
    # ① 修改角色：勾选列表，只剩一个角色时它不能取消
    menu_ = check_menu([(r, r == zq['role'], r == zq['role']) for r in ('坐席', '客服主管', '售后负责人', '知识库负责人', '管理员')])
    tip = '<div style="padding-top: 92px;">%s</div>' % tooltip(LAST_ROLE)
    roles_pick = row('<div>%s</div>' % menu_ + tip, 8, 'flex-start')
    # ② 修改数据范围：全部店铺 / 指定店铺 + 勾选店铺
    scope_pick = row(scope_popover(False) + scope_popover(True), 16, 'flex-start')
    # ③ 修改后：改过的格旁标「已修改」，行首警示色条；吸底保存栏写修改摘要
    summary = '赵倩 角色：知识库负责人 → 坐席、知识库负责人；赵倩 店铺范围：全部店铺 → Forcome Direct'
    changed = p20_rows([p20_row('wanglei'), p20_row('zhaoqian', ['坐席', '知识库负责人'], 'Forcome Direct', role_edit=True, scope_edit=True)], row_tones={1: 'warning'})
    bar = save_bar(2, summary)
    # ④ 保存结果（K6）
    ok = toast('success', '设置已保存', '赵倩 店铺范围：Forcome Direct → 全部店铺，已记入审计日志（刘洋 10:24）。')
    fail = toast('error', '保存失败：网络不可用', '修改已保留在页面上。', link('立即重试', 12))
    off = toast('warning', '网络已断开，暂未保存', '修改已保留在页面上。恢复连接后自动重试保存，无需手动操作。', row(spinner(12, T['ink4']) + nowrap('等待网络恢复…', 12, T['ink3']), 6))
    back = toast('neutral', '已自动重试并保存', '10:26 网络恢复后重试成功：赵倩 店铺范围：Forcome Direct → 全部店铺，已记入审计日志。')
    # ⑤ 保存时的报错写在格子下方；已停用的成员不能改，悬停写原因
    errs = p20_rows([p20_row('zhaoqian', scope='—', scope_edit=True, scope_err='请至少选择一个店铺'),
                     p20_row('liuyang', ['坐席'], role_edit=True, role_err='至少要有一位在职的管理员')], row_tones={0: 'warning', 1: 'warning'})
    gone = p20_rows([p20_row('chenchen', status='已停用')])
    gone_tip = row(tooltip('已停用的成员不能修改角色与数据范围'), 0)
    # ⑥ 并发（G7）
    g7 = banner('warning', '赵倩刚被周敏修改（10:24）', '周敏改了：角色。你的修改还没保存，已保留在表格中；可先查看最新内容再改，或用你的内容覆盖。',
                row(btn('查看最新', 'secondary', 'sm', 'refresh') + btn('覆盖保存', 'danger_outline', 'sm'), 8))
    g7_many = banner('warning', '赵倩等 2 人刚被他人修改', '你的修改还没保存，已保留在表格中；可先查看最新内容再改，或用你的内容覆盖。',
                     row(btn('查看最新', 'secondary', 'sm', 'refresh') + btn('覆盖保存', 'danger_outline', 'sm'), 8))
    g7_unknown = banner('warning', '赵倩刚被他人修改', '你的修改还没保存，已保留在表格中；可先查看最新内容再改，或用你的内容覆盖。',
                        row(btn('查看最新', 'secondary', 'sm', 'refresh') + btn('覆盖保存', 'danger_outline', 'sm'), 8))
    # ⑦ 离开（G8）
    leave = dialog('离开前保存修改？', muted('「团队与权限」有 2 项未保存的修改。放弃后恢复为上次保存的值。', 13),
                   btn('继续编辑', 'secondary', st='focus') + btn('放弃修改', 'danger_outline') + btn('保存并离开', 'primary'), 460, 'warning')
    # ⑧ 「从钉钉添加」抽屉与成员下拉
    drawer_ = '<div style="height: 500px; display: flex;">%s</div>' % add_drawer(True)
    roles_ok = grid(''.join(checkbox(r, r == '坐席') for r in ('坐席', '客服主管', '售后负责人', '知识库负责人', '管理员')), 3, 12, extra='row-gap: 8px;')
    filling = '<div style="width: 400px; background: #ffffff; border: 1px solid %s; border-radius: 12px; padding: 12px 14px;">%s</div>' % (
        T['line'], field('角色', roles_ok, True, hint='可多选，权限取并集'))
    picks = col(candidate_list(p20_candidates()) + candidate_list([], empty_text='钉钉通讯录里的人都已分配角色') +
                candidate_list([], search='李', empty_text='没有匹配的人') + cap('填写时没有报错：角色下方写说明') + filling, 10)
    added = toast('success', '已添加成员', '%s · 坐席，已记入审计日志（刘洋 10:24）。' % DINGTALK_NEWCOMERS[0]['name'])
    add_fail = toast('error', '保存失败：网络不可用', '填写的内容已保留在抽屉里。', link('立即重试', 12))
    taken = '<div style="width: 400px;">%s</div>' % field('成员', select_box(DINGTALK_NEWCOMERS[0]['name'], st='error'), True, error='%s已经分配过角色' % DINGTALK_NEWCOMERS[0]['name'])
    add_leave = dialog('离开前保存修改？', muted('「从钉钉添加成员」填写的内容还没保存，放弃后不保留。', 13),
                       btn('继续编辑', 'secondary', st='focus') + btn('放弃修改', 'danger_outline') + btn('保存并离开', 'primary'), 460, 'warning')
    return frame(cap('P20 补充小样（第一阶段，待办 06）· ① 修改角色：点「角色」格展开勾选列表（P20 能分配的五个角色，没有生产厂对接人）；只剩一个角色时它不能取消，悬停写原因') + roles_pick +
                 cap('② 修改数据范围：点「数据范围」格展开，「全部店铺（含以后新增的）」或「指定店铺」，选指定店铺时下方勾选店铺（列全部店铺）') + scope_pick +
                 cap('③ 修改后：改过的格旁标「已修改」，该行行首警示色条；吸底保存栏写「有 N 项未保存修改」（N 为改过的格数）与修改摘要，几项用「；」接着写，放不下截断、悬停看全部；「放弃」直接撤销全部修改，「保存」不二次确认') + changed + bar +
                 cap('④ 保存结果：成功浮层写修改摘要；断网时保留修改并在恢复后自动重试（K6），仍失败转红色失败浮层') + grid(ok + fail, 2, 12, extra='align-items: start;') + grid(off + back, 2, 12, extra='align-items: start;') +
                 cap('⑤ 保存时的报错写在格子下方，整批都不保存：「指定店铺」没勾店铺；去掉了最后一位在职管理员的「管理员」角色') + errs +
                 cap('已停用的成员：角色与数据范围的格子不能改，悬停写原因') + gone + gone_tip +
                 cap('⑥ 有人已被别人改过（G7）：整批都不保存，表格上方给横幅；几个人时标题写「等 N 人」、不写是谁，一个人但对不出是谁改的（这个人已不在成员表里，例如刚回到通讯录、角色被清空）同样写「他人」；「覆盖保存」需二次确认（同 P18）') + g7 + g7_many + g7_unknown +
                 cap('⑦ 有未保存的修改时离开本页（G8，切换设置菜单、顶栏导航、头像菜单）；切「角色权限」页签不算离开') + '<div style="display: flex; justify-content: center;">%s</div>' % leave +
                 cap('⑧ 「从钉钉添加」右侧抽屉（宽 440）：成员、角色、数据范围都必填，数据范围默认不选；保存时一次报全并定位到第一个错误；在抽屉里直接保存，不进吸底保存栏') +
                 row(drawer_ + picks, 24, 'flex-start') +
                 cap('选的人刚被别人添加过（报在「成员」上）；添加结果；有输入时关闭抽屉（G8）') + taken + grid(added + add_fail, 2, 12, extra='align-items: start;') +
                 '<div style="display: flex; justify-content: center;">%s</div>' % add_leave,
                 w=WW, gap=10)


def k21():
    ok = lambda k, v: row(icon('check_c', 14, T['ok'], 2) + nowrap(k, 12, T['ink2'], 600) + text(v, 12, T['ink3']), 6, 'flex-start')
    d1 = dialog('发布「订单查询」处理说明 v3？', col(ok('回归', 'v3 草稿 · 跑 1 次：意图、方案与审批项、发送方式、硬规则全部通过') + ok('judge 质量分', '4.4 · 上一版 v2 4.3'), 6) +
                banner('warning', '发布后自动发送暂停，回归连过 5 次后恢复', '暂停期间合格来信只出待审草稿；恢复后回到「全量」。'),
                btn('取消', 'secondary') + btn('发布 v3', 'primary'), 460, desc='发布记入审计日志，可查看历史版本与对比。')
    d2 = dialog('发布「修改订单」处理说明 v5？', col(ok('回归', 'v5 草稿 · 跑 1 次：意图、方案与审批项、发送方式、硬规则全部通过') + ok('judge 质量分', '4.2 · 上一版 v4 4.2'), 6) +
                banner('warning', '已升为一步确认的格同样暂按主管审批，回归连过 5 次后恢复', '本意图已升档的格：改地址 × 不涉及金额；暂停期间待执行中的单转主管审批。'),
                btn('取消', 'secondary') + btn('发布 v5', 'primary'), 460, desc='发布记入审计日志，可查看历史版本与对比。')
    return frame(BS.rule_tabs('处理说明') + BS.p19_guide() +
                 cap('③ 发布的二次确认（v2.50）：已放开自动发送的「订单查询」发布 v3；有已升为一步确认的格的「修改订单」发布 v5（09-12，同 K30 ⑤）') +
                 grid(dlg_box(d1) + dlg_box(d2), 2, 24, extra='align-items: start;') + k21_label(), w=WW, gap=14)


def k21_label():
    """K21 补充小样（4.5，v2.53，D-43）：回归样例列表标出「待标注」（排在前面）；点待标注的行打开右侧抽屉标注期望意图、期望审批项、
    期望发送方式与参考回复。期望值按工单实际的最终处置预填，客服主管只确认或改，不从空白填。"""
    L = REG_LABEL
    pend = sum(1 for c in REG_CASES if c[3] == '待标注')
    active = INTENT_GUIDE['regress'][1]
    rows = []
    for no, src, case, st, at in REG_CASES:
        p = st == '待标注'
        rows.append([nowrap(no, 13, T['accent'], 600), nowrap(src, 12, T['ink2']), ellipsis(case, 13, T['ink'] if p else T['ink2']),
                     chip('待标注', 'warning', 11, dot=True) if p else chip('可用', 'success', 11),
                     nowrap(at, 12, T['ink3']), btn('标注', 'secondary', 'sm') if p else link('查看', 12)])
    from common import mtable
    tbl = mtable([('样例 · 工单', 'left'), ('来源', 'left'), ('情形', 'left'), ('状态', 'left'), ('加入', 'left'), ('', 'right')], rows,
                    '150px 140px minmax(0, 1fr) 84px 60px 64px', selected=(0,), bars={1: 'warning', 2: 'warning'}, py=10)
    head = between(row(text('回归样例 · %s' % INTENT_GUIDE['intent'], 16, T['ink'], 700) + nowrap('可用 %d · 待标注 %d' % (active, pend), 12, T['ink3']), 8),
                   seg(['全部 %d' % (active + pend), '待标注 %d' % pend, '可用 %d' % active], '全部 %d' % (active + pend), 'sm'))
    hint = row(icon('info', 14, T['ink4']) + muted('被拒草稿、知识缺口来源工单、意图判错来的样例先「待标注」，排在前面，补齐期望值才计入回归；回放样本与正反例导入时已带期望值，直接可用。'
                                                 '只显示前 6 条。', 12), 6, 'flex-start')
    page = '<div style="padding: 20px 24px; display: flex; flex-direction: column; gap: 12px; width: 1100px;">%s%s%s</div>' % (head, tbl, hint)
    kv = col(BS.kvl('来源', '被拒草稿 · %s' % L['rejected'], 72) + BS.kvl('AI 草稿', L['draft'], 72) + BS.kvl('实际处置', L['final'], 72), 4)
    mail = '<div style="background: %s; border: 1px solid %s; border-radius: 8px; padding: 8px 12px; font-size: 13px; line-height: 1.55; color: %s;">“%s”</div>' % (
        T['subtle'], T['line'], T['ink'], L['mail'])
    items = col(''.join(row(icon('check_c', 14, T['ok'], 2) + nowrap(t, 13, T['ink']) + spacer() + icon('x', 13, T['ink4']), 6) for t in L['items']) +
                link('添加审批项', 12, 'plus'), 6)
    body = (banner('info', '期望值已按工单的实际处置预填', '取自这张工单最终的意图、批准执行的审批项与实际发出的回复。请核对，不对的直接改；确认后计入回归。') +
            kv + field('来信（已脱敏）', mail) +
            field('期望意图', select_box(L['intent'], width='100%'), True, hint='预填：工单最终的意图') +
            field('期望审批项', items, True, hint='预填：批准并执行的审批项') +
            field('期望发送方式', seg(['待审草稿', '自动发送', '转人工'], L['mode']), True, hint='预填：坐席审后发出') +
            field('参考回复', textarea_box(L['reply'].replace('\n\n', ' '), st='default', h=118), True, hint='预填：%s 实际发出的回复' % L['final'].split('，')[-1].replace('回复已发出', '').strip()))
    drw = BS.drawer('标注回归样例', body, btn('取消', 'secondary') + btn('确认，计入回归', 'primary', 'md', 'check'), 520,
                    '%s · %s · 被拒草稿 · 待标注' % (L['ticket'], L['customer']))
    over = BS.drawer_over('<div style="width: %dpx; height: 100%%; background: %s;">%s</div>' % (WW - 32, T['canvas'], page), drw, WW - 32, 920)
    return cap('④ 补充小样（v2.53）· 回归样例列表与「待标注」：回归样例卡的「全部样例」进列表，待标注的排在前面；点「标注」打开右侧抽屉，期望值按工单实际的最终处置预填，客服主管确认或改') + over


def dlg_box(h):
    return '<div style="display: flex; justify-content: center;">%s</div>' % h


# ---------------------------------------------------------------- K18 审计日志的可见范围
def k18():
    import build_audit as AU
    # ① 李婷（坐席）：只见自己的操作，操作人筛选锁定为本人
    mine = [r for r in AUDIT_LOG if r[1] == '李婷']
    cols = [c for c in AU.COLS if c[0] != '来源']
    a = frame(cap('① 李婷 · 坐席') + AU.audit_page_head() +
              banner('info', '你只能看到自己的操作记录', '操作人筛选已锁定为本人；客服主管与管理员可查看全部（10.2）。') +
              AU.audit_filters('李婷', who_locked=True, compact=True) +
              AU.audit_table(mine, cols=cols, tpl='44px 112px 210px 72px minmax(0, 1fr) 14px', viewer='坐席') + muted('共 %d 条' % len(mine), 12), w=W)
    # ② 刘洋（管理员，无财务权限）：展开 S-20260909-0016 的记录，财务字段前后值显示「已隐藏」；管理员打不开 P13，售后单编号不可点
    d = AUDIT_EXPAND_DEMO
    role = STAFF[AU.NAME_KEY[d['who']]]['role']
    ip = [r[7] for r in AUDIT_LOG if r[1] == d['who']][0]  # 同一操作人的来源 IP
    f0 = d['fields'][0]
    rec = (d['at'], d['who'], role, '售后单', d['obj'], d['action'], '%s：%s → %s' % (f0[0], f0[1], f0[2]), ip, False)
    exp = AU.audit_expand(d['fields'], hide_fin=True, meta='%s · %s · %s · 来源 IP %s' % (d['at'], d['who'], role, ip))
    b = frame(cap('② 刘洋 · 管理员（没有财务权限）') + AU.audit_page_head() +
              row(icon('lock', 14, T['ink4']) + muted('你的角色没有财务权限：成本、承担比例、结算金额的前后值显示「已隐藏」，其他字段照常显示。', 12), 6) +
              AU.audit_filters(None, '近 7 天', d['obj'], compact=True) +
              AU.audit_table([rec], 0, exp, AU.changed_count(d['fields']), cols=cols, tpl='76px 128px 200px 80px minmax(0, 1fr) 14px', viewer='管理员'), w=W)
    pics = '<div style="display: flex; gap: 0px; align-items: stretch;">%s<div style="width: 1px; background: %s; margin: 0px 15px 0px 16px;"></div>%s</div>' % (a, T['line'], b)
    return col(pics + k18_more(), 16)


def k18_more():
    """K18 的补充小样（第一阶段实现时确认，待办 30，10-05）：第一阶段几种记录的写法、列表为空、导出、自定义时间。"""
    import build_audit as AU
    from build_states_as import range_picker
    rows = AUDIT_P1_MORE
    count = lambda n, denied: nowrap('共 %d 条 · 越权访问 %d 条 · 点行展开完整前后值' % (n, denied), 12, T['ink3'])
    week = '09-05 至 09-11 近 7 天'
    tpl = AU.TPL.replace('64px', '76px', 1)  # 跨天时时间列写「月-日 时:分」，加宽
    a = frame(cap('① 周敏 · 近 7 天：第一阶段的几种记录。导出审计日志本身也记一条；新建没有前值，摘要写「字段：— → 后」，「等 N 项」为有值的字段数；'
                  '店铺范围的越权访问写越权的店铺（本例陈晨的店铺范围只有 Forcome Direct）；时间写「月-日 时:分」；周敏打不开 P18，店铺编号不可点') +
              AU.audit_filters(None, '近 7 天') +
              col(row(label(week) + count(len(rows), sum(1 for r in rows if r[8])), 8) + AU.audit_table(rows, tpl=tpl, viewer='客服主管'), 10), w=WW)
    none = '<div style="background: #ffffff;">%s</div>' % empty('search', '没有符合条件的操作记录', '当前筛选：近 7 天 · 操作人 王磊 · 店铺。换个条件试试，或清除筛选。',
                                                               btn('清除筛选', 'secondary', 'md', 'x'))
    b = frame(cap('② 列表为空：说明写当前筛选；偏离默认（今天、其余都没选）时给「清除筛选」，没有分页') +
              AU.audit_filters('王磊', '近 7 天', obj_type='店铺') +
              col(row(label(week) + count(0, 0), 8) + AU.audit_table([], tpl=tpl, empty_html=none), 10), w=WW)
    busy = AU.audit_page_head(actions=btn('正在生成，约 3 秒', 'secondary', 'md', loading=True))
    done = '<div style="display: flex; justify-content: flex-end;">%s</div>' % toast('success', '已导出 %s · 已记入审计日志' % AUDIT_EXPORT_FILE)
    c = frame(cap('③ 导出（K5）：按当前筛选，不分页；生成中与完成。文件名：今天「审计日志_今天_0911」、近 7 天「审计日志_近7天_0905-0911」、自定义「审计日志_0901-0911」') +
              busy + done, w=W)
    picker = '<div style="padding-left: 96px;">%s</div>' % range_picker()
    e = frame(cap('④ 自定义：点「自定义」弹出区间日历（同 P13 费用发生日），点第二天即生效；表头上方写起止') +
              AU.audit_filters(None, '自定义', compact=True) + picker + row(label('09-01 至 09-11') + count(17, 1), 8), w=W)
    return col(a + b + '<div style="display: flex; gap: 0px; align-items: stretch;">%s<div style="width: 1px; background: %s; margin: 0px 15px 0px 16px;"></div>%s</div>' % (c, T['line'], e), 16)


# ---------------------------------------------------------------- K19 第一阶段报表
def p17_p1_kpis():
    R = REPORT
    return grid(kpi('工单量', str(R['tickets_week']), R['tickets_delta'], 'muted', '近 7 天 · 客户来信新建或重开') +
                kpi('首响中位数', R['frt_median'], R['frt_delta'], 'success', '来信到首次回复 · 按来信到达归期') +
                kpi('SLA 达标率（亚马逊）', R['sla_rate'], R['sla_delta'], 'success', '未达标 %d 封' % R['sla_miss']), 3, 12)


def p17_p1_daily(P, drill=True, h=220):
    """每日工单量。drill=False（管理员没有工单页权限）：不可点、没有「查看明细」。"""
    R = REPORT
    d10 = [x for x in R['daily'] if x[0] == '09-10'][0]
    tip = P.drill_tip('09-10 · %d 单' % (d10[1] + d10[2]), ['亚马逊 %d · Shopify 与邮件 %d' % (d10[1], d10[2])], 'P04 工单（%s）' % P1_DRILL['label']) if drill else ''
    body = P.legend([('亚马逊', T['amazon']), ('Shopify 与邮件', T['shopify'])]) + P.stacked_columns(R['daily'], h, 80, 20, hover=R['daily'].index(d10) if drill else None, tip=tip)
    extra = None if drill else chip('没有工单页权限 · 不可下钻', 'muted', 11, 'lock')
    return P.chart_card('每日工单量', '按渠道堆叠 · 近 7 天' + (' · 点柱下钻' if drill else ''), body, extra=extra)


def p17_p1_cost(P, extra=(), hover=None, tip=''):
    """售后成本按责任类型（本月，不随时间筛选；随店铺筛选、不随站点）。extra：排在最后的「未登记责任」（名称, 金额, 单数）；hover / tip 同 hbars"""
    cbr = cost_by_resp()
    order = sorted(cbr.items(), key=lambda x: -x[1]) + [(n, v) for n, v, _ in extra]
    lt = ledger_totals()
    tot = round(sum(v for _, v in order), 2)
    count = lt['count'] + sum(c for _, _, c in extra)
    return P.chart_card('售后成本按责任类型', '产品成本 + 运费 + 额外赔偿 + 其他',
                        between(row(text(money(tot), 20, T['ink'], 700) + muted('售后成本 · %d 单 · 来自登记台账，不含待确认 · 点条下钻' % count, 12), 8, 'baseline'), '') +
                        P.hbars(order, money, 130, T['accent'], 96, 12, 14, hover=hover, tip=tip), tag=P.lock_tag())


def p17_p1_cost_empty(P):
    """本月还没有登记的售后成本（不含待确认）：卡头 $0.00 · 0 单，没有条，「查看明细」照常进 P13 本月"""
    return P.chart_card('售后成本按责任类型', '产品成本 + 运费 + 额外赔偿 + 其他',
                        row(text(money(0), 20, T['ink'], 700) + muted('售后成本 · 0 单 · 来自登记台账，不含待确认', 12), 8, 'baseline') +
                        muted(COST_EMPTY_NOTE, 12), tag=P.lock_tag())


def plain_tip(title, lines):
    """悬停提示（不可下钻的条）：同 drill_tip，没有「点击查看明细」一行"""
    body = ''.join('<div style="color: rgba(255,255,255,0.82);">%s</div>' % l for l in lines)
    return '<div style="background: %s; color: #ffffff; font-size: 12px; line-height: 1.5; border-radius: 8px; padding: 7px 10px; box-shadow: %s; white-space: nowrap; display: flex; flex-direction: column; gap: 1px;"><div style="font-weight: 600;">%s</div>%s</div>' % (
        T['ink'], SHADOW_MD, title, body)


def p17_p1_notes():
    return row(row(icon('info', 13, T['ink4']) + nowrap('只统计经店铺邮箱发出的回复', 12, T['ink3']), 5) +
               row(icon('alert', 13, T['warn'], 2) + nowrap('Shopify 订单只回补了 %d 天，更早的 Shopify 来信可能关联不到订单' % SHOPIFY_BACKFILL_DAYS, 12, T['warn']), 5), 16)


def p17_p1(P):
    """第一阶段 P17（周敏）：筛选去掉标签；3 个指标；每日工单量 + 售后成本按责任类型；标题下两条注（prd_c P17「第一阶段」）。"""
    desc = col(nowrap('数据来源：工单（店铺邮箱）、平台订单、登记台账 · 更新于 %s' % report_updated(), 13, T['ink3']) + p17_p1_notes(), 6)
    head = page_head('报表', desc, btn('导出', 'secondary', 'md', 'download'))
    # 指标数字为示例；界面不显示「指标为示例数据」（图注，待办 24 协调者 10-14 决定 Q1）
    filt = row(seg(['近 7 天', '本月', '自定义'], '近 7 天') + nowrap('09-05 至 09-11', 12, T['ink3']) + divider(True, 16) +
               filter_chip('店铺', '全部') + filter_chip('站点', '全部'), 8)
    charts = grid(p17_p1_daily(P, True, 300) + p17_p1_cost(P), template='minmax(0, 1.25fr) minmax(0, 1fr)', gap=14, extra='align-items: start;')
    return app('zhoumin', '报表', ['报表'], head + content(filt + p17_p1_kpis() + charts, '14px 24px', 12), phase1=True)


def k19():
    import build_approval_kb_reports as P  # 图表部件与 P17 共用
    s = 0.7
    page = scaled(p17_p1(P), 1440, 900, s)
    admin = frame(cap('另一张小图 · 刘洋（管理员）局部 1:1') + p17_p1_kpis() + p17_p1_daily(P, False, 170) +
                  row(icon('lock', 14, T['ink4']) + muted('没有财务权限：不显示售后成本卡；没有工单页权限：每日工单量不可点、没有「查看明细」。', 12), 6, 'flex-start'),
                  w=WW - int(1440 * s) - 24)
    top = '<div style="display: flex; gap: 24px; align-items: flex-start; background: %s;">%s%s</div>' % (T['canvas'], page, admin)
    return col(top + k19_more(P), 24)


def k19_more(P):
    """补充小样（待办 24 · 协调者 10-14 决定 Q2–Q7）：对比的写法、没有可比值、未归属的未达标来信、第一阶段的无数据（K4）与加载中（K3）。"""
    third = 'width: %dpx;' % ((WW - 32 - 24) // 3)
    cmp_ = frame(cap('① 本月：对比上月同期（上月 1 日到上月同一天）；工单量一律中性色，首响变长、达标率降低为红色') +
                 grid(kpi('工单量', '298', '较上月同期 -3%', 'muted', '本月 · 客户来信新建或重开') +
                      kpi('首响中位数', '3h 19m', '较上月同期 +1h 05m', 'danger', '来信到首次回复 · 按来信到达归期') +
                      kpi('SLA 达标率（亚马逊）', '94.1%', '较上月同期 -0.8 个百分点', 'danger', '未达标 9 封'), 3, 12), w=WW)
    none_ = frame(cap('② 自定义 09-01 至 09-03：上一周期（前 3 天）没有可比的值时不写对比；首响不足 1 小时写分钟') +
                  grid(kpi('工单量', '41', None, 'muted', '09-01 至 09-03 · 客户来信新建或重开') +
                       kpi('首响中位数', '35m', None, 'muted', '来信到首次回复 · 按来信到达归期') +
                       kpi('SLA 达标率（亚马逊）', '100%', None, 'muted', '未达标 0 封'), 3, 12), w=WW)
    unassigned = frame(cap('③ 店铺「全部」且有未归属店铺的未达标来信：副标题写其中几封未归属（它们没有工单，下钻到 P04 列不出，P04 的封数少这几封）；选定店铺时不计入也不写') +
                       '<div style="%s">%s</div>' % (third, kpi('SLA 达标率（亚马逊）', R_SLA_UNASSIGNED[0], REPORT['sla_delta'], 'success',
                                                              '未达标 %d 封 · 其中 %d 封未归属店铺' % R_SLA_UNASSIGNED[1:])), w=WW)
    # K4 第一阶段：三张指标「—」；「每日工单量」的位置换成空状态卡；售后成本卡（本月，不随时间筛选）照常显示
    filt = row(seg(['近 7 天', '本月', '自定义'], '近 7 天') + nowrap('09-05 至 09-11', 12, T['ink3']) + divider(True, 16) +
               filter_chip('店铺', 'Forcome Direct', True) + filter_chip('站点', '全部') + link('清除筛选', 12), 8)
    kpis_ = grid(''.join(kpi(k, '—', sub='所选范围无数据') for k in ['工单量', '首响中位数', 'SLA 达标率（亚马逊）']), 3, 12)
    blank = card(empty('chart', '所选范围没有数据', '近 7 天 Forcome Direct 没有工单。调整时间、店铺或站点后再看。',
                       row(btn('调整筛选', 'primary', 'md', 'filter') + btn('清除筛选', 'secondary'), 8), compact=True), pad='20px 24px')
    k4p1 = frame(cap('④ 无数据（K4 第一阶段）：本期没有客户来信触发的新建或重开、也没有到达的客户来信；「调整筛选」点开自定义区间日历，「清除筛选」只在偏离默认时出现') +
                 filt + kpis_ + grid(blank + p17_p1_cost(P), template='minmax(0, 1.25fr) minmax(0, 1fr)', gap=14, extra='align-items: start;'), w=WW)
    # K3 第一阶段：保留筛选与标题，三张指标与两张图表骨架
    ks = grid(''.join(card(skel('55%', 10) + skel('70%', 22, 6) + skel('40%', 8), pad='12px 14px', gap=9) for _ in range(3)), 3, 12)
    ch_ = lambda: card(between(skel('120px', 12), skel('64px', 10)) + skel('100%', 150, 6), pad='14px 16px', gap=12)
    loading = row(seg(['近 7 天', '本月', '自定义'], '近 7 天') + nowrap('09-05 至 09-11', 12, T['ink3']) + divider(True, 16) +
                  filter_chip('店铺', '全部') + filter_chip('站点', '全部') + row(spinner(14) + nowrap('正在加载 · 更新于 %s' % report_updated(), 12, T['ink3']), 6), 8)
    k3p1 = frame(cap('⑤ 加载中（K3 第一阶段）：超过 300ms 未返回显示骨架，超过 10 秒转加载失败') + loading + ks +
                 grid(ch_() + ch_(), template='minmax(0, 1.25fr) minmax(0, 1fr)', gap=14), w=WW)
    # 待办 25 · 协调者 10-14 决定 Q1–Q5：责任类型为空的金额单列「未登记责任」（不可点）、本月没有售后成本、导出（K5）
    un, uv, uc = R_COST_UNREGISTERED
    half = (WW - 16) // 2
    cost_un = frame(cap('⑥ 售后成本：责任类型为空的单（历史导入缺责任、进行中的手工登记还没填）单列「未登记责任」排在最后，金额照常计入卡头（与 P13 合计同一视图）；'
                        'P13 没有「未登记」的责任筛选，这一条不可点，悬停不写下钻。成本卡随店铺筛选（下钻带店铺），不随时间与站点') +
                    p17_p1_cost(P, extra=[R_COST_UNREGISTERED], hover=4, tip=plain_tip('%s · %s' % (un, money(uv)), ['%d 单 · 责任类型未登记' % uc])), w=half)
    cost_none = frame(cap('⑦ 本月还没有登记的售后成本（不含待确认）：卡头 $0.00 · 0 单，没有条；「查看明细」照常进 P13 本月') + p17_p1_cost_empty(P), w=half)
    busy = page_head('报表', nowrap('数据来源：工单（店铺邮箱）、平台订单、登记台账 · 更新于 %s' % report_updated(), 13, T['ink3']),
                     btn('正在生成，约 3 秒', 'secondary', 'md', loading=True))
    done = '<div style="display: flex; justify-content: flex-end;">%s</div>' % toast('success', '已导出 ' + EXPORT_FILE, '已记入审计日志')
    export = frame(cap('⑧ 导出（K5）：按当前筛选（期间、店铺、站点）与字段权限同步生成一个 xlsx——「指标」（条件与三个指标的本期、上一周期、对比）、「每日工单量」、'
                       '「售后成本按责任类型」（只在有财务权限时有，没有时文件里没有任何成本字段）；文件名 近 7 天「报表_近7天_0905-0911」、本月「报表_本月_0901-0911」、'
                       '自定义「报表_0901-0903」；生成中与完成，失败按 G5「导出失败：原因」+「立即重试」') + busy + done, w=WW)
    pair = '<div style="display: flex; gap: 16px; align-items: stretch;">%s%s</div>' % (cost_un, cost_none)
    return col(cmp_ + none_ + unassigned + k4p1 + k3p1 + pair + export, 16)


# 补充小样⑥ 的数字：未登记责任的金额与单数（示例；示例数据里没有历史导入的单）
R_COST_UNREGISTERED = ('未登记责任', 36.50, 3)
COST_EMPTY_NOTE = '本月还没有登记的售后成本'

# 补充小样③ 的数字：达标率与未达标封数、其中未归属店铺的封数
R_SLA_UNASSIGNED = ('96.4%', 11, 2)


# ---------------------------------------------------------------- K20 第一阶段渠道卡
def k20():
    S = STORES[0]
    samples = [
        ('已连接', BS.ch_card('message', 'Gmail', state('已连接'), [], tone='ok', sync=CHANNEL_SYNC['Gmail'], test=False)),
        ('同步延迟 · 钉钉 2 小时、其他 10 分钟', BS.ch_card('users', '钉钉', state('同步延迟'), [], tone='warn', card_tone='warning', sync=BS.DINGTALK_LATE_SYNC, test=False)),
        ('连接异常 · 连续 3 次失败', BS.ch_card('store', '亚马逊 SP-API', state('连接异常'), [], tone='bad', card_tone='danger', sync=CHANNEL_SYNC['SP-API 异常'], test=False)),
        ('未连接', BS.ch_card('store', 'Shopify Admin API', state('未连接'), [], tone='muted', test=False, sub_text='尚未授权')),
        ('模拟数据 · 仅开发测试环境', BS.ch_card('message', 'Gmail', row(chip('模拟数据', 'info', 11) + state('已连接'), 6), [], tone='ok', sync=CHANNEL_SYNC['Gmail'], test=False)),
    ]
    strip = grid(''.join(col(c + nowrap(t, 11, T['ink3'], 600), 6) for t, c in samples), 5, 12)
    st_col = row(nowrap('店铺表「状态」列的写法：', 12, T['ink3']) + BS.store_status(S) + BS.store_status(S, ('Gmail', '同步延迟')) + BS.store_status(S, ('SP-API', '连接异常')) +
                 BS.store_status(STORES[1], (QIYE, '连接异常')) +
                 muted('（店铺任一连接异常时，所属渠道卡同时显示最差状态）', 12), 14)
    ding = '<div style="width: 470px;">%s</div>' % BS.dingtalk_card(phase1=True)
    # 补充小样（待办 09 Q2–Q4、Q6 · 10-06 用户确认）：Gmail 卡同步延迟与连接异常、钉钉卡连接异常的第一阶段写法；「测试连接」的结果浮层
    cards = grid(''.join(col(c + nowrap(t, 11, T['ink3'], 600), 6) for t, c in [
        ('Gmail 同步延迟 · 超过 10 分钟没同步成功', BS.gmail_card_p1('同步延迟')),
        ('Gmail 连接异常 · 连续 3 次失败（全站横幅同 G4）', BS.gmail_card_p1('连接异常')),
        ('钉钉连接异常 · 只提醒管理员、不出横幅', BS.dingtalk_card(err=True)),
        ('Gmail 几个邮箱同时异常、一个延迟（横幅同 G4）', BS.gmail_card_p1('异常与延迟')),
        ('钉钉从没同步成功过 · 连续 3 次失败', BS.dingtalk_card(err='never'))]), 3, 12)
    n_mail = lambda p: sum(1 for s_ in STORES if s_['provider'] == p)  # 测试连接浮层的邮箱数按示例数据（D-28 后 Gmail 3 个、163 企业邮箱 1 个）
    tests = row(toast('success', '连接正常', 'Gmail：%d 个邮箱均可访问' % n_mail('Gmail')) + toast('success', '连接正常', '钉钉：通讯录可访问') +
                toast('error', '测试连接失败：support@forcome.mx 无法访问', GMAIL_GUIDE) +
                toast('success', '连接正常', '163 企业邮箱：%d 个邮箱均可访问' % n_mail(QIYE)) +
                toast('error', '测试连接失败：%s 无法访问' % QIYE_ISSUE['mailbox'], QIYE_GUIDE) +
                toast('error', '测试连接失败：钉钉通讯录无法访问', '请检查应用凭据与通讯录权限') +
                toast('success', '连接正常', 'Shopify：2 个店铺均可访问') +
                toast('error', '测试连接失败：forcome.mx 无法访问', '请检查 Admin API 应用凭据与授权范围') +
                toast('success', '连接正常', '亚马逊 SP-API：2 个店铺均可访问') +
                toast('error', '测试连接失败：%s 无法访问' % AMAZON_ISSUE['store'], '请检查 SP-API 应用凭据与卖家授权') +
                toast('error', '测试连接失败：订单通知队列（SQS） 无法访问', '请检查 AWS 访问密钥与队列地址'), 12, 'flex-start', wrap=True)
    # 补充小样（待办 11 · 协调者 10-06 决定，套用 Gmail 已确认的写法）：Shopify 卡同步延迟与连接异常（按店铺）；Gmail 与 Shopify 同时异常时
    # 全站横幅各一条、Gmail 在上（G4 写法，「查看渠道状态」只对管理员）；Shopify 连接异常与恢复的站内通知、P27 的对象与「补拉」
    shop_cards = grid(''.join(col(c + nowrap(t, 11, T['ink3'], 600), 6) for t, c in [
        ('Shopify 同步延迟 · 超过 10 分钟没同步成功', BS.shopify_card_p1('同步延迟')),
        ('Shopify 连接异常 · 连续 3 次失败（全站横幅同 G4）', BS.shopify_card_p1('连接异常'))]), 3, 12)
    banners = col(banner('danger', *G4_BANNER, action=btn('查看渠道状态', 'secondary', 'sm')) +
                  banner('danger', *G4_BANNER_SHOPIFY, action=btn('查看渠道状态', 'secondary', 'sm')), 8, 'width: 1100px;')
    # 补充小样（待办 12 · 协调者 10-06 决定 Q1–Q7，套用 Shopify 的写法）：亚马逊卡同步延迟与连接异常（按店铺；SQS 行各状态下照写）、
    # SQS 行的四种写法（只影响这一行）；三个渠道同时异常时横幅 Gmail → 亚马逊 → Shopify；亚马逊连接异常与恢复的站内通知、P27 的对象与「补拉」
    amz_cards = grid(''.join(col(c + nowrap(t, 11, T['ink3'], 600), 6) for t, c in [
        ('亚马逊同步延迟 · 超过 10 分钟没同步成功', BS.amazon_card_p1('同步延迟')),
        ('亚马逊连接异常 · 连续 3 次失败（全站横幅同 G4）', BS.amazon_card_p1('连接异常'))]), 3, 12)
    sqs_rows = row(''.join(col(BS.sqs_line(s) + nowrap(t, 11, T['ink3'], 600), 6) for s, t in zip(SQS_STATES, [
        '正常 · 等待拉取的通知少于 10 条（有积压时黄色）', '积压 · 等待拉取的通知 ≥ 10 条（每分钟检查一次）', '拉取失败 · 连续 3 次', '未连接 · 没配置 SQS'])),
        24, 'flex-start')
    # 补充小样（待办 13 · 协调者 10-06 决定 Q2）：订单回补行的四种写法
    backfill_rows = row(''.join(col(BS.backfill_line(s) + nowrap(t, 11, T['ink3'], 600), 6) for s, t in zip(BACKFILL_STATES, [
        '未开始 · 连接上的店铺有还没回补的（含上线后新加的店铺）', '进行中 · 已回补笔数为各店铺合计', '已完成 · 连接上的店铺都回补完了',
        'Shopify 没开通 read_all_orders · 回补完成后'])), 24, 'flex-start')
    amz_banners = col(banner('danger', *G4_BANNER, action=btn('查看渠道状态', 'secondary', 'sm')) +
                      banner('danger', *G4_BANNER_AMAZON, action=btn('查看渠道状态', 'secondary', 'sm')) +
                      banner('danger', *G4_BANNER_SHOPIFY, action=btn('查看渠道状态', 'secondary', 'sm')), 8, 'width: 1100px;')
    amz_notices = row(''.join(col(nowrap(title, 13, T['ink'], 600) + nowrap(body, 12, T['ink3']) + nowrap('P18 · 亚马逊 SP-API', 11, T['ink4']), 2,
                                  'padding: 8px 12px; border: 1px solid %s; border-radius: 8px; background: #ffffff;' % T['line'])
                              for title, body in AMAZON_NOTICES) +
                      col(nowrap(AMAZON_AUDIT['object'] + ' · 恢复连接', 13, T['ink'], 600) + nowrap(AMAZON_AUDIT['summary'], 12, T['ink3']) +
                          nowrap('补拉：' + AMAZON_AUDIT['backfilled'], 12, T['ink3']), 2,
                          'padding: 8px 12px; border: 1px solid %s; border-radius: 8px; background: #ffffff;' % T['line']), 12, 'flex-start')
    notices = row(''.join(col(nowrap(title, 13, T['ink'], 600) + nowrap(body, 12, T['ink3']) + nowrap('P18 · Shopify', 11, T['ink4']), 2,
                              'padding: 8px 12px; border: 1px solid %s; border-radius: 8px; background: #ffffff;' % T['line'])
                          for title, body in SHOPIFY_NOTICES) +
                  col(nowrap(SHOPIFY_AUDIT['object'] + ' · 恢复连接', 13, T['ink'], 600) + nowrap(SHOPIFY_AUDIT['summary'], 12, T['ink3']) +
                      nowrap('补拉：' + SHOPIFY_AUDIT['backfilled'], 12, T['ink3']), 2,
                      'padding: 8px 12px; border: 1px solid %s; border-radius: 8px; background: #ffffff;' % T['line']), 12, 'flex-start')
    # 补充小样（D-28，待办 34）：163 企业邮箱卡同步延迟与连接异常（写法套用 Gmail 卡，恢复指引按服务商）；Gmail 与 163 企业邮箱同时异常时横幅各一条、
    # 从上到下 Gmail、163 企业邮箱、亚马逊、Shopify；163 企业邮箱连接异常与恢复的站内通知、P27 的对象与「补拉」
    qiye_cards = grid(''.join(col(c + nowrap(t, 11, T['ink3'], 600), 6) for t, c in [
        ('163 企业邮箱同步延迟 · 超过 10 分钟没同步成功', BS.qiye_card_p1('同步延迟')),
        ('163 企业邮箱连接异常 · 连续 3 次失败（全站横幅同 G4）', BS.qiye_card_p1('连接异常'))]), 3, 12)
    qiye_banners = col(banner('danger', *G4_BANNER, action=btn('查看渠道状态', 'secondary', 'sm')) +
                       banner('danger', *G4_BANNER_QIYE, action=btn('查看渠道状态', 'secondary', 'sm')), 8, 'width: 1100px;')
    qiye_notices = row(''.join(col(nowrap(title, 13, T['ink'], 600) + nowrap(body, 12, T['ink3']) + nowrap('P18 · 163 企业邮箱', 11, T['ink4']), 2,
                                   'padding: 8px 12px; border: 1px solid %s; border-radius: 8px; background: #ffffff;' % T['line'])
                               for title, body in QIYE_NOTICES) +
                       col(nowrap(QIYE_AUDIT['object'] + ' · 恢复连接', 13, T['ink'], 600) + nowrap(QIYE_AUDIT['summary'], 12, T['ink3']) +
                           nowrap('补拉：' + QIYE_AUDIT['backfilled'], 12, T['ink3']), 2,
                           'padding: 8px 12px; border: 1px solid %s; border-radius: 8px; background: #ffffff;' % T['line']), 12, 'flex-start')
    return frame(BS.p18(phase1=True) + cap('卡头小样 · 卡片状态的五种写法') + strip + cap('店铺表状态列') + st_col +
                 cap('钉钉卡 · 第一阶段已连接') + ding +
                 cap('补充小样 · 第一阶段 Gmail 卡同步延迟与连接异常、钉钉卡连接异常（下一行为边界：几个邮箱同时异常、钉钉从没同步成功过）') + cards +
                 cap('补充小样 · 「测试连接」的结果（G5 浮层；测试中按钮置灰转圈；测试连接不改状态，Gmail、Shopify、亚马逊测完立即同步一次；'
                     '亚马逊另探一次订单通知队列，店铺与队列都访问不了时写「Forcome Auto、订单通知队列（SQS） 无法访问」）') + tests +
                 cap('补充小样 · 第一阶段 Shopify 卡同步延迟与连接异常（按店铺；回补行在同步延迟时照写，连接异常时不显示）') + shop_cards +
                 cap('补充小样 · Gmail 与 Shopify 同时连接异常：全站横幅各一条，Gmail 在上（G4 写法）') + banners +
                 cap('补充小样 · Shopify 连接异常与恢复的站内通知（G10 写法）、P27 的对象与「补拉」') + notices +
                 cap('补充小样 · 第一阶段亚马逊卡同步延迟与连接异常（按店铺；订单通知队列一行各状态下照写；回补行在同步延迟时照写，连接异常时不显示）') + amz_cards +
                 cap('补充小样 · 订单通知队列（SQS）行的四种写法（只影响这一行：不改卡片与店铺的连接状态、不出横幅、不发通知）') + sqs_rows +
                 cap('补充小样 · 订单回补行的四种写法（亚马逊卡在订单通知队列行之后、Shopify 卡在店铺行之后；只汇总连接上的店铺，'
                     '天数取各店铺回补窗口中最短的；该平台没有连接上的店铺或卡片连接异常时不显示，部分店铺未连接时照写；管理员用部署子命令 order-backfill 开始，'
                     '上线后新加的店铺、改了平台、平台标识或数据来源的店铺回到未开始，再执行一次）') + backfill_rows +
                 cap('补充小样 · Gmail、亚马逊、Shopify 同时连接异常：全站横幅各一条，从上到下 Gmail、亚马逊、Shopify（G4 写法）') + amz_banners +
                 cap('补充小样 · 亚马逊连接异常与恢复的站内通知（G10 写法）、P27 的对象与「补拉」') + amz_notices +
                 cap('补充小样 · 第一阶段 163 企业邮箱卡同步延迟与连接异常（按邮箱，写法同 Gmail 卡；恢复指引为检查客户端授权码与网易后台的 IMAP、客户端登录设置）') + qiye_cards +
                 cap('补充小样 · Gmail 与 163 企业邮箱同时连接异常：全站横幅各一条，从上到下 Gmail、163 企业邮箱、亚马逊、Shopify（G4 写法）') + qiye_banners +
                 cap('补充小样 · 163 企业邮箱连接异常与恢复的站内通知（G10 写法）、P27 的对象与「补拉」') + qiye_notices, w=1472, gap=12)


# ---------------------------------------------------------------- K22–K24 客服主管的设置页「SLA」「标签库」「模板」（局部 1:1）
def k22():
    amz = between(row(channel('亚马逊') + nowrap('%d 小时' % SLA_HOURS['亚马逊'], 14, T['ink'], 700) + nowrap('自然小时 · 平台考核', 12, T['ink3']), 10),
                  chip('锁定只读', 'muted', 11, 'lock'))
    inner = between(row(channel('Shopify') + channel('邮件') + nowrap('内部目标', 13, T['ink'], 600), 8),
                    row(input_box(str(SLA_HOURS['内部目标']), width='72px', suffix='小时', mono=True) + nowrap('1–72 的整数小时，可按店铺覆盖', 12, T['ink4']), 8))
    rows = []
    for s_ in STORES:
        v = SLA_OVERRIDES[s_['id']]
        val = row(chip('覆盖', 'accent', 11) + nowrap('%d 小时' % v, 13, T['ink'], 600) + icon('edit', 13, T['ink4']), 6) if v else \
            row(nowrap('继承', 12, T['ink4']) + nowrap('%d 小时' % SLA_HOURS['内部目标'], 13, T['ink3']), 6)
        rows.append([nowrap(s_['name'], 13, T['ink'], 600), '<div style="display: flex;">%s</div>' % channel(s_['platform']), val, link('恢复继承', 12) if v else link('覆盖', 12)])
    t = table([('店铺', 'left'), ('平台', 'left'), ('内部目标', 'left'), ('', 'right')], rows, '180px 100px minmax(0, 1fr) 64px', dense=True)
    sla_card = card(amz + divider() + inner + col(label('店铺覆盖') + t, 8), title=row(text('首次回复时限', 13, T['ink'], 700) + nowrap('对每封客户来信计时（R-SL）', 12, T['ink4']), 8),
                    pad='14px 16px', gap=12)
    # 工作时间（票 07 07-9，D-33 ⑨）：客服主管在 SLA 页编辑，修改记审计；从保存后到达的来信起按新工作时间算，已到达的不重算
    days = row(''.join(checkbox(d, d not in ('周六', '周日')) for d in ('周一', '周二', '周三', '周四', '周五', '周六', '周日')), 14, wrap=True)
    times = row(input_box('09:00', width='84px', mono=True) + nowrap('至', 12, T['ink3']) + input_box('18:00', width='84px', mono=True) + nowrap('北京时间', 12, T['ink4']), 8)
    ex = '<div style="display: flex; align-items: center; gap: 8px; background: %s; border: 1px solid %s; border-radius: 8px; padding: 8px 10px;">%s%s</div>' % (
        T['subtle'], T['line'], nowrap('算例', 12, T['ink3'], 600), nowrap('周五 16:00 起 4 个工作小时 → 下周一 11:00', 13, T['ink'], 600))
    wt = card(field('工作日', days) + field('时段', times) + col(kv('节假日', '不扣') + kv('换算', '1 个工作日 = 9 个工作小时'), 4) + ex +
              muted('修改从保存后到达的来信起按新工作时间算，已到达的不重算；记入审计日志。生产厂任务、人工操作清单等时限按工作时间计算（R-CL-01、R-CL-02）。', 12),
              title=row(text('工作时间', 13, T['ink'], 700) + nowrap('不扣节假日', 12, T['ink4']), 8), pad='14px 16px', gap=12)
    inner = '<div style="display: grid; grid-template-columns: minmax(0, 1.2fr) minmax(0, 1fr); gap: 16px; align-items: start;">%s%s</div>' % (sla_card, wt)
    # 带设置外壳的整页（票 13，四方对照改动清单第 17 条）
    return BS.spage('zhoumin', 'SLA', 'SLA', '首次回复时限与工作时间。修改在底部统一保存，并记入审计日志。', '', inner, save_bar(0, '修改时限、店铺覆盖或工作时间后在这里统一保存'))


def k23():
    rows = [[pill(n), text(d, 13, T['ink2']), nowrap('%d 张工单' % c, 13, T['ink2']), state(st), row(link('编辑', 12) + link('停用', 12), 10)] for n, d, c, st in TAG_LIBRARY]
    t = table([('标签', 'left'), ('说明', 'left'), ('近 30 天使用', 'right'), ('状态', 'left'), ('操作', 'left')], rows, '120px minmax(0, 1fr) 120px 96px 96px', py=11)
    note = row(icon('info', 14, T['ink4']) + muted('一张工单最多 5 个标签，坐席只能选用；报表可按标签筛选。停用而不删除，已打在工单上的标签保留。', 12), 6, 'flex-start')
    page = BS.spage('zhoumin', '标签库', '标签库', '坐席给工单打的手工标签。新增、编辑与停用记入审计日志。', btn('新增标签', 'primary', 'md', 'plus'), t + note)
    body = field('名称', input_box(TAG_LIBRARY[0][0], st='error'), True, error='标签名已存在，请换一个') + \
        field('说明', textarea_box(None, '写明什么情况打这个标签', 'error', 64, '0 / 60'), True, error='请填写说明')
    drw = BS.drawer('新增标签', body, btn('取消', 'secondary') + btn('保存', 'primary'), 440, '保存后坐席即可选用，记入审计日志。')
    # 带设置外壳的整页 + 点「新增标签」后的右侧抽屉（保存时校验）
    return col(page + cap('点「新增标签」· 右侧抽屉，保存时校验') + BS.drawer_over(page, drw, 1440, 900), 10)


def k24():
    rows = [[nowrap(n, 13, T['ink'], 600), cat(u), nowrap(lg, 13, T['ink2']), nowrap(ch_, 13, T['ink2']), ellipsis(st, 13, T['ink2']), nowrap(up, 13, T['ink3']), link('编辑', 12)]
            for n, u, lg, ch_, st, up in TEMPLATES]
    t = table([('模板', 'left'), ('用途', 'left'), ('语言', 'left'), ('渠道', 'left'), ('适用店铺', 'left'), ('更新', 'left'), ('', 'right')], rows,
              'minmax(0, 1fr) 100px 90px 72px 240px 72px 40px', sel=0, py=11)
    # 签名不再是一种模板（票 07 07-2）：只在 P18 店铺抽屉维护
    note = row(icon('info', 14, T['ink4']) + muted('进展回复模板不得含承诺、金额与具体时刻（R-SL-05），保存时检查。「进展回复」已放开自动发送时，改进展回复模板会暂停它，回归连过 5 次后恢复（R-SD-06）。签名在「渠道与店铺」的店铺抽屉里维护，不在这里。', 12), 6)
    page = BS.spage('zhoumin', '模板', '模板', '进展回复与通知模板；按语言、渠道与店铺生效。修改记入审计日志。', btn('新建模板', 'primary', 'md', 'plus'), t + note)
    D = TEMPLATE_DEMO
    var = lambda v: '<span style="font-size: 12px; font-weight: 600; color: %s; background: %s; border-radius: 4px; padding: 0px 5px;">%s</span>' % (T['accent_ink'], T['accent_bg'], v)
    bad = '<span style="background: %s; color: %s; font-weight: 600; border-radius: 4px; padding: 0px 3px; text-decoration: underline wavy %s;">%s</span>' % (T['bad_bg'], T['bad'], T['bad_solid'], D['bad'])
    txt = D['body'].replace('{客户名}', var('{客户名}')).replace('{订单号}', var('{订单号}')).replace(D['bad'], bad)
    tools = row(nowrap('插入变量', 12, T['ink3']) + var('{客户名}') + var('{订单号}') + var('{店铺名}') + spacer() +
                btn('插入链接', 'secondary', 'sm', 'link', disabled=True, reason='渠道含亚马逊：亚马逊渠道只允许纯文字，不能插入链接'), 6)
    body = (field('名称', input_box(D['name']), True) +
            grid(field('用途', select_box('进展回复')) + field('语言', select_box('英语')) + field('渠道', select_box('全部')), 3, 10) +
            field('适用店铺', select_box('全部店铺')) +
            field('正文', textarea_box(txt, None, 'error', 96), True, error='进展回复不得含具体时刻：「%s」（R-SL-05）' % D['bad']) + tools +
            row(icon('lock', 13, T['ink4']) + muted('渠道含亚马逊时按纯文字保存，插入链接置灰。', 12), 6))
    drw = BS.drawer('编辑模板 · ' + D['name'], body, btn('取消', 'secondary') + btn('保存', 'primary'), 460, '修改记入审计日志；已发出的回复不受影响。')
    # 带设置外壳的整页 + 点「编辑」后的右侧抽屉
    return col(page + cap('点第一行「编辑」· 右侧抽屉，保存时检查') + BS.drawer_over(page, drw, 1440, 900), 10)


# ---------------------------------------------------------------- K25 工厂账号的抽屉与停用对接人（票 13 D31、票 07 07-6）
def k25():
    """P24 的三个右侧抽屉与停用对接人：从钉钉添加生产厂成员、编辑负责的 SKU（含成本，一个 SKU 只能归一家）、编辑来信邮箱；
    停用对接人前未完成的任务先转给同厂其他对接人，没有时不能停用。"""
    add_ = BS.drawer('从钉钉添加生产厂成员', field('生产厂', select_box('生产厂 FQD'), True) +
                     field('成员', select_box(None, '搜索姓名或邮箱'), True, hint='只列钉钉通讯录里「生产厂 FQD」部门的在职成员') +
                     field('身份', col(radio('对接人', True) + radio('负责人'), 8), True,
                           hint='对接人分配「生产厂对接人」角色，登录工厂工作台；负责人不分配系统角色，只在比例协商升级时商定'),
                     btn('取消', 'secondary') + btn('保存', 'primary'), 440, '保存记入审计日志。')
    sku_row = lambda k, on, err=None: col(row(checkbox('%s · %s' % (k, PARTS[k]), on) +
                                              ('<div style="margin-left: auto; width: 96px;">%s</div>' % input_box('%.2f' % SKU_COST[k] if SKU_COST.get(k) else None, '成本', prefix='$') if on else ''), 8) +
                                          (row(icon('alert', 13, T['bad'], 2) + text(err, 12, T['bad']), 4, 'flex-start') if err else ''), 4)
    sku_ = BS.drawer('编辑负责的 SKU · 生产厂 FZJ', input_box(None, '搜索 SKU 或名称', icon_name='search') +
                     col(sku_row('FC-V2-CB01', True) + sku_row('FC-V2-HS02', True, 'FC-V2-HS02 已归属生产厂 FQD；一个 SKU 只能归属一家生产厂，请先在 FQD 去掉') + sku_row('FC-V2-DC01', False), 10) +
                     muted('勾选的 SKU 填成本（美元），与归属一起保存；没填成本的在 I20 显示「未填成本」，不阻止提交。', 12),
                     btn('取消', 'secondary') + btn('保存', 'primary'), 440, '售后单按 SKU 派发给本厂；修改记入审计日志。')
    f = FACTORIES['FQD']
    mail_ = BS.drawer('编辑来信邮箱 · 生产厂 FQD', col(''.join(row('<div style="flex: 1;">%s</div>' % input_box(m) + icon_btn('x', size=32), 6) for m in f['mail']) +
                                                    '<div style="display: flex;">%s</div>' % link('添加邮箱', 12, 'plus'), 8) +
                      muted('该厂对接人与业务邮箱，用于识别生产厂来信（来源「生产厂」，R-FT-06）；保存后新到的来信按它识别。', 12),
                      btn('取消', 'secondary') + btn('保存', 'primary'), 440, '修改记入审计日志。')
    open_tasks = [('%s · %s' % (t_['aftersales'], t_['type']), t_['state']) for t_ in FACTORY_TASKS if t_['factory'] == 'FQD' and t_['state'] != '已完成']  # 同 P21 陈工的任务
    n = len(open_tasks)
    why = '生产厂 FQD 没有其他对接人，请先添加对接人'
    stop_ = dialog('停用对接人陈工？', muted('停用后陈工不能登录工厂工作台。未完成的任务先转给同厂其他对接人；每家生产厂至少要有一名对接人。', 12) +
                   handover_block('未完成的任务', open_tasks, '没有未完成的任务',
                                  select_box(None, '没有可选的对接人', 'disabled'), error='生产厂 FQD 只有陈工一名对接人'),
                   '<div style="flex: 1; min-width: 0px; display: flex; align-items: center; gap: 6px;">%s%s</div>' % (icon('lock', 14, T['ink4']), nowrap(why, 12, T['ink3'])) +
                   btn('取消', 'secondary') + btn('转交并停用', 'danger', disabled=True, reason=why), 520, 'warning')
    return frame(grid(col(cap('「从钉钉添加生产厂成员」') + add_, 8) + col(cap('「编辑负责的 SKU」· FC-V2-HS02 已归属 FQD') + sku_, 8) +
                      col(cap('来信邮箱旁「编辑」') + mail_, 8), 3, 24, extra='align-items: start;') +
                 cap('对接人行尾「更多 → 停用」· FQD 只有一名对接人（%d 个未完成的任务无人可接）' % n) + stop_, w=WW, gap=10)

# ---------------------------------------------------------------- K26 外部调用记录（票 07 07-8，D-33 ⑧）
def k26():
    """P18 异常卡「查看调用记录」的去向：P26 外部调用记录抽屉，带该渠道（店铺邮箱另带邮箱）与「只看失败」；不另做错误日志页。
    底图为 163 企业邮箱连接异常时的 P26（数据源行标连接异常，SMTP 发信有失败）。"""
    import build_settings_more as BSM
    D = CALL_LOG_DEMO
    H = dict(HEALTH)
    H['sources'] = [(n, CHANNEL_SYNC['163 企业邮箱 异常'], th, '连接异常') if n.startswith('163') else (n, t, th, st) for n, t, th, st in HEALTH['sources']]
    H['calls'] = [(n, c, '33.3%', p, q) if n.startswith('163 企业邮箱') else (n, c, e, p, q) for n, c, e, p, q in HEALTH['calls']]
    page = BSM.p26(H)
    filt = row(filter_chip('渠道', D['channel'], True) + filter_chip('时间', D['range']), 8)
    rows = [[nowrap(t, 13, T['ink2']), col(nowrap(api, 13, T['ink'], 600) + text(err, 12, T['bad']), 2), '<div style="display: flex;">%s</div>' % chip('失败', 'danger', 11, dot=True),
             nowrap(ms, 13, T['ink3'])] for t, api, ms, err in D['rows']]
    t = table([('时间', 'left'), ('接口 · 返回的错误', 'left'), ('结果', 'left'), ('耗时', 'right')], rows, '64px minmax(0, 1fr) 56px 36px', dense=True)
    body = (filt + between(row(toggle(True, '只看失败') + muted('%s · 失败 %d 条' % (D['range'], len(D['rows'])), 12), 12), link('清除筛选', 12)) + t +
            row(icon('info', 14, T['ink4']) + muted('可按渠道（邮箱、店铺）、用途与时间筛选；清除筛选看全部调用。只记时间、接口、结果、耗时与返回的错误；模型调用（NewAPI）的「接口」写用途、请求的模型与响应返回的实际型号。', 12), 6, 'flex-start'))
    drw = BS.drawer('外部调用记录', body, btn('关闭', 'secondary'), 560, '从「渠道与店铺」163 企业邮箱卡「查看调用记录」进入，已带该邮箱与「只看失败」。')
    return col(cap('163 企业邮箱 amz-auto@forcome.com 连接异常时点渠道卡「查看调用记录」· P26 上打开右侧抽屉') + BS.drawer_over(page, drw, 1440, BSM.P26_H), 10)


SPEC = {
    'K5': '服务端按当前筛选与字段权限同步生成：生成中按钮转圈并写「正在生成，约 3 秒」；完成后浏览器直接下载，浮层「已导出 %s · 已记入审计日志」；不留存文件、没有导出记录页。' % EXPORT_FILE,
    'K8': 'P18 点「新增店铺」或行尾「编辑」从右侧滑出抽屉（页面保持可见）：店铺名、平台、站点（多选）、默认站点、进线邮箱（逐行登记地址与服务商 Gmail / 163 企业邮箱，163 企业邮箱的行另填客户端授权码、IMAP 服务器与端口并可测试连接，D-28）、平台标识、签名（只在这里维护，抽屉里没有覆盖项，D-33 ②）；开发测试环境另有「数据来源：真实接口 / 模拟数据」（新建时默认模拟数据），生产环境不显示也不接受。店铺名重复、平台标识为空、邮箱格式错误在字段下方报错，多个错误一次列全；保存按钮保持可点，点击后定位到第一个错误（AC-ST-01）。保存记入审计日志，未归属队列中收件地址匹配的来信自动归位。下方补充小样：进线邮箱没有错误时的提示、亚马逊店铺的平台标识、进线邮箱重复（每个地址一条错误）、其余必填项、编辑抽屉标题、保存结果浮层（成功 3 秒消失；失败保留输入、可立即重试）、店铺表为空、新增时的未保存离开（G8）；163 企业邮箱的行（待办 34）：授权码必填（新加或从 Gmail 改来时）、已保存时只写「已保存」可重新填写、测试连接中与行内结果、第二阶段起的 SMTP 服务器与端口；SMTP 按 IMAP 服务器推出（手动改过的不再跟着变）、SMTP 必填与端口校验、「测试连接」IMAP 与 SMTP 两行结果（v2.42，D-33 ⑦⑪）。授权码加密保存，抽屉与接口都不回显；改授权码记审计只写「客户端授权码已重新填写」。',
    'K10': '二次确认弹窗列出该成员的未关闭工单与进行中售后单，分别选接手人：工单只列店铺范围包含这些工单所属店铺的在职坐席与客服主管（没有人能全部接时按店铺分组，D-33 ④），售后单只列有该店铺范围的售后负责人；他发起的审批单单列一块「随工单一并转交的审批单」，说明句写明审批单与人工操作清单随工单转交、持有的审批处理锁立即释放（v2.42，D-33 ③）；选齐后「改派并停用」，变更记审计（AC-ST-02）。成员在钉钉离职后自动停用，其未关闭工单与进行中售后单进入客服主管改派队列，名下审批单与人工操作清单随工单一并转交（AC-ST-05，通知见 G10 ⑨）。示例：停用李婷，未关闭工单按 data.TICKETS 计 → 接手人陈晨，进行中售后单 0 张；另一张小图（完整版）：停用王磊，4 张进行中售后单但没有其他售后负责人，「改派并停用」置灰并写原因。下方为第一阶段补充小样（待办 23，协调者 2026-10-14 决定）：只检查进行中售后单（没有「未关闭工单」区块），一个「接手人」下拉（必要时按店铺分组），不可用的两种写法，P20 行尾「更多」与停用结果。',
    'K15': '页签「风险信号 · 7」，7 条风险信号命中即转人工，多条命中取优先级最高的一条（data.RISK_SIGNALS）。安全事故、平台风险、疑似提示注入、要求真人、无法处理的内容锁定，写「不可关闭」（17-6，D-37）；重复联系、高价值可关，行内写明关闭影响「关闭需二次确认：近 30 天约少转人工 N 封」（data.RISK_OFF_IMPACT），关闭二次确认并写明影响（关闭后命中的来信不再转人工，可能自动发送），确认后进入吸底保存栏。高价值阈值可改（默认 $300），二次确认并记审计；关闭高价值或改阈值的二次确认写「超过 $300 的审批项仍一律走主管审批，不随这里变」（R-AP-09，v2.50）。每个信号下「关键词 N 个」只读展开（代码仓库维护，随回归发布，P19 不能改；本例展开平台风险）；平台风险、重复联系、高价值、要求真人四类有「命中后预先起草」开关（默认开，起草风险工单参考草稿，I29），其余三类写「不起草」。「发送方式与阈值」页签名旁圆点表示该页签有未保存修改。',
    'K17': '权限矩阵一张表全部展开（不折叠），按 工单 / 审批 / 售后 / 知识 / 报表 / 设置 / 工厂 分组，能力行照 prd_d 10.1 的 32 行（不分阶段，D-36；能力文案为 10.1 那一行去掉规则号的缩写，合并期第 1 片）；● 有权限、○ 只能看自己发起或负责的（「○ 自己登记的」写明范围）、「—」无权限、文字为部分能力。只读，按角色固定。矩阵下方为成员抽屉改「语言」（点语言格打开，只勾选语言，保存记审计「修改语言」，v2.42，D-33 ⑩）。下方为 P20 第一阶段的补充小样（待办 06，10-06 用户确认）：格内修改角色与数据范围、改过的格与吸底保存栏（K6）、保存结果与断网、保存时的报错（含至少一位在职管理员）、已停用的成员、并发（G7）、离开（G8）、「从钉钉添加」抽屉与成员下拉、添加结果。',
    'K18': '两张小图：① 李婷（坐席）视角：页头提示「你只能看到自己的操作记录」，操作人筛选锁定为本人，列表只有李婷的记录；② 刘洋（管理员，没有财务权限）视角：展开 S-20260909-0016 的记录（data.AUDIT_EXPAND_DEMO），展开列出该单前后任一侧有值的全部字段、变化的标出，产品成本、运费、额外赔偿、其他、承担比例的前后值显示灰色「已隐藏」，其他字段照常显示；摘要「等 N 项」的 N 是变化的字段数；管理员打不开 P13，售后单编号不可点（10.2、D-24）。示例为完整版，第一阶段只有 P27「第一阶段」列出的对象类型。下方为补充小样（待办 30，10-05 用户确认）：第一阶段几种记录的写法、列表为空、导出、自定义时间。',
    'K19': '周敏视角，第一阶段外壳（导航 工单 · 售后 · 报表，无店铺范围与搜索）：筛选 近 7 天 · 本月 · 自定义 · 店铺 · 站点；标题下「数据来源：工单（店铺邮箱）、平台订单、登记台账 · 更新于 %s」（取各进线邮箱（Gmail、163 企业邮箱）、亚马逊订单、Shopify 订单中最旧的同步）与两条注；指标 3 个；图表 每日工单量 + 售后成本按责任类型（卡头总额即售后成本）。右为管理员视角局部：没有售后成本卡，每日工单量不可点、没有「查看明细」（三张指标同样不可点）。导出同步生成后直接下载，记入审计（K5）。'
           '「更新于」今天写时分，不是今天写「09-10 10:12」，不在今年写全年份，从没同步成功过写「更新于 —」；取全部已连接的数据源，不随店铺筛选变化。'
           '对比：近 7 天「较前 7 天」、本月「较上月同期」、自定义「较前 N 天」；工单量写相对变化取整（持平写「持平」）、一律中性色，首响写差值（缩短绿色、变长红色），'
           'SLA 写差值「个百分点」保留一位（升高绿色、降低红色）；上一周期没有可比的值或本期为「—」时不写。随期间变化的副标题写「近 7 天」「本月」或起止。'
           '首响不足 1 小时写「35m」，其余写「2h 14m」（超过 24 小时照写小时）。自定义不能选今天之后，不设最长，柱多时横轴日期抽稀、超过 14 根柱不标合计。'
           '下钻链接另带报表当前的店铺与站点筛选。界面不显示「指标为示例数据」（原型数字为示例）。下方补充小样①–⑤见待办 24 协调者 10-14 决定 Q1–Q7。'
           '售后成本卡（待办 25 协调者 10-14 决定 Q1–Q5，补充小样⑥–⑧）：本月（费用发生日本月 1 日至今天）、随店铺筛选（下钻带店铺），不随时间与站点；条按金额从大到小，金额为 0 的不出条，'
           '责任类型为空的单列「未登记责任」排在最后、不可点；单数与 P13 合计行「合计 · N 单」同口径；点条进 P13（本月 + 该责任 + 店铺），「查看明细」不带责任；本月没有时卡头 $0.00 · 0 单。'
           '导出一个 xlsx：「指标」「每日工单量」与（有财务权限时）「售后成本按责任类型」三张表，没有财务权限时文件里没有任何成本字段。' % report_updated(),
    'K20': '刘洋视角，第一阶段外壳：亚马逊 SP-API（订单同步与 SQS 状态、订单回补 %d 天已完成）、Shopify Admin API（回补 %d 天 · 未开通 read_all_orders）、Gmail（3 个邮箱，收件与「已发送」）、163 企业邮箱（1 个邮箱，收件与「已发送」，D-28）、钉钉（同步延迟 · 最近同步 %s，超过 2 小时，只提醒管理员、不出全站横幅；通讯录每个整点全量对账一次、失败不重试，每次失败算一次：上次成功超过 2 小时为同步延迟，连续 3 次失败为连接异常，待办 05 · 10-06）；积加与易仓合为一张灰色虚线卡「第二阶段接入」，没有同步时间与测试连接；不显示 17TRACK。店铺表没有覆盖项列，进线邮箱下一行写用途与服务商，没有吸底保存栏。下方为卡头小样（已连接 · 同步延迟 · 连接异常 · 未连接 · 模拟数据）、店铺表状态列写法与钉钉卡第一阶段已连接时的说明行（没有钉钉内免登）；补充小样（待办 09，10-06 用户确认）：Gmail 卡同步延迟（每个延迟的邮箱一行，其余说明行照常）与连接异常（每个异常的邮箱一行原因与恢复指引、来信暂存、「重新检测」；第一阶段不发信、没有错误日志页）、钉钉卡连接异常（从没同步成功过写「通讯录尚未同步成功」）、几个邮箱同时异常（每个一行、次数为实际的连续失败次数，暂存说明只写一次，延迟行在后；协调者 10-06 决定），以及 Gmail、钉钉两张卡「测试连接」的结果浮层（测试连接不改状态，Gmail 测完立即同步一次）。卡片状态按各邮箱的同步记录：Gmail 卡取各邮箱中最差的状态、最近同步取各邮箱中最旧的一次。补充小样（待办 11、12，协调者 10-06 决定，套用 Gmail 已确认的写法、按店铺）：Shopify 与亚马逊卡同步延迟与连接异常、「测试连接」浮层、几个渠道同时异常时的横幅叠放（Gmail、亚马逊、Shopify）、连接异常与恢复的站内通知与 P27 写法；亚马逊卡另有「订单通知队列（SQS）」一行的四种写法（正常 · 积压 N / 积压 N 条 / 拉取失败 / 未连接），只影响这一行。补充小样（待办 13，协调者 10-06 决定）：订单回补行的四种写法（未开始 / 进行中 · 已回补 N 笔 / 已完成 / 未开通 read_all_orders），只汇总连接上的店铺、天数取最短的；该平台没有连接上的店铺、卡片连接异常时不显示，部分店铺未连接时照写；新加的店铺、改了平台、平台标识或数据来源的店铺回到未开始。补充小样（待办 34，D-28）：163 企业邮箱卡同步延迟与连接异常（写法同 Gmail 卡，恢复指引为检查客户端授权码与网易后台的 IMAP、客户端登录设置）、「测试连接」浮层、Gmail 与 163 企业邮箱同时异常的横幅叠放（Gmail、163 企业邮箱、亚马逊、Shopify）、连接异常与恢复的站内通知与 P27 写法。' % (BS.AMZ_BACKFILL_DAYS, SHOPIFY_BACKFILL_DAYS, BS.DINGTALK_LATE_SYNC),
    'K21': '左侧 12 个意图（每项写发布版本，「未收到与异常」选中并标「草稿 v5 未发布」）；上方「发布版本 v4 · 09-08 周敏 · 草稿 v5（未发布）」与店铺下拉；中间五段说明（适用与不适用、处理步骤、何时给哪种方案、3 版草稿如何区分、语气与禁忌），「何时给哪种方案」一段标「Forcome Direct 覆盖」；下接「正反例」（正例与反例各两条，写来信原文与判到哪个意图，可「从工单添加」，随说明发布并进回归样例，D-37）。右栏自上而下：✦ 本周修改建议（19-8，每周一 09:30 按坐席修改、拒绝原因与意图纠正起草，卡头写「采纳写进草稿 v5，发布后生效」（v2.50），每条写改哪一段、改成什么、依据哪几张工单，逐条「采纳」写进草稿版本或「忽略」）；结构化部分（只读，代码执行，含「前置条件」一行）；回归结果「上次回归 v5 草稿 · 跑 1 次：18 / 20 通过」，下列代码逐条判定的四项（意图 20 / 20 · 方案与审批项 18 / 20 · 发送方式 20 / 20 · 硬规则 20 / 20），再一行「judge 质量分 4.1 · 上一版 v4 4.3」标「低于上一版 · 不拦发布」；展开 1 条未通过样例（期望「先补发」，实际「先查件」）；「发布 v5」置灰，悬停「还有 2 条回归样例的代码判定项未通过，全部通过后才能发布」。发布与放开自动发送是两道门：发布只要求代码判定项跑 1 次全部通过，judge 质量分不拦发布；放开或恢复自动发送按 R-SD-06（v2.48，ADR 0014 修订 2026-12-04 第二批）。每次发布记入审计，可查看历史版本与对比（D-21）。',
    'K22': '首次回复时限：亚马逊 24 小时（自然小时，平台考核，锁定只读）；Shopify 与邮件内部目标 24 小时（1–72 的整数小时）+ 店铺覆盖表（继承 / 覆盖值，示例 forcome.mx 覆盖为 12 小时，data.SLA_OVERRIDES）。工作时间：周一至周五 09:00–18:00（北京时间），不扣节假日，1 个工作日 = 9 个工作小时，算例「周五 16:00 起 4 个工作小时 → 下周一 11:00」（R-CL-01、R-CL-02）。修改进吸底保存栏，记审计。工作时间由客服主管编辑（勾选工作日、填时段），从保存后到达的来信起按新工作时间算，已到达的不重算（v2.42，D-33 ⑨）。带设置外壳的整页（v2.42）。',
    'K23': '带设置外壳的整页（v2.42）。表格：标签 · 说明 · 近 30 天使用 · 状态 · 操作（data.TAG_LIBRARY 4 个）；「新增标签」右侧抽屉，名称不重复、说明必填，保存时校验；停用而不删除（已打在工单上的保留）；表下注「一张工单最多 5 个标签，坐席只能选用；报表可按标签筛选」。',
    'K25': 'P24 的三个右侧抽屉（宽 440，K8 同款）与停用对接人（v2.42，D-33 ⑥⑪）：「从钉钉添加生产厂成员」——生产厂、成员（只列钉钉通讯录里该厂部门的在职成员）、身份（对接人分配「生产厂对接人」角色；负责人不分配系统角色）；「编辑负责的 SKU」——搜索并勾选，勾选的 SKU 填成本（美元），一个 SKU 只能归属一家生产厂，重复时在该行下写出当前归属；「编辑来信邮箱」——逐行登记、可多个，用于识别生产厂来信；对接人行尾「更多 → 停用」：未完成的任务先转给同厂其他对接人，没有其他对接人时下拉置灰、「转交并停用」置灰并写原因。都记审计。',
    'K26': 'P18 异常卡「查看调用记录」的去向（v2.42，D-33 ⑧）：P26 系统状态上打开右侧抽屉「外部调用记录」（宽 560），已带该渠道（店铺邮箱另带该邮箱）与「只看失败」；筛选芯片可改渠道、时间（默认近 24 小时），「清除筛选」看全部调用；每条写时间（时分秒）· 接口 · 返回的错误 · 结果 · 耗时；不另做错误日志页。底图为 163 企业邮箱连接异常时的 P26：数据源行标「连接异常」，外部调用里 163 SMTP 发信有失败（data.CALL_LOG_DEMO、HEALTH）。',
    'K24': '带设置外壳的整页（v2.42）。表格：模板 · 用途（进展回复 / 通知；签名不再是一种模板，只在 P18 店铺抽屉维护，D-33 ②）· 语言 · 渠道 · 适用店铺 · 更新（data.TEMPLATES）；编辑用右侧抽屉（含适用店铺），正文支持变量（客户名、订单号、店铺名）；渠道含亚马逊时只允许纯文字，插入链接置灰并说明原因；进展回复模板不得含承诺、金额与具体时刻（R-SL-05），保存时检查，本例正文含「by Friday」报错；表下注另写「进展回复」已放开自动发送时改模板会暂停它，回归连过 5 次后恢复（R-SD-06，v2.52）。',
}


def build():
    V = lambda t, spec, f, trig: variant(t, spec, f, W, trigger=trig)
    VW = lambda t, spec, f, trig: variant(t, spec, f, WW, trigger=trig)
    body = col(
        grid(V('K2 待审核为空', '页签「待审核」计数为 0，空状态说明待审核收哪几类（FAQ 候选、✦ 缺口起草、✦ 种子起草），并给出知识缺口入口（19-2，D-37；种子起草 v2.48）。', k2(), '没有分给自己的待审核条目'), 2, 32) +
        grid(V('K3 报表加载中', '保留筛选与标题，指标与图表显示骨架；超过 10 秒转加载失败（设计规范第 9 节）。画面为报表页局部 1:1。', k3(), '打开报表或切换筛选，数据超过 300ms 未返回') +
             V('K4 报表无数据', '所选范围无数据时指标显示「—」，主区给出调整筛选与清除筛选。画面为报表页局部 1:1。', k4(), '筛选组合没有任何工单或售后单（AC-RP-03）'), 2, 32) +
        grid(V('K5 导出', SPEC['K5'], k5(), '报表、台账或审计日志点「导出」') +
             V('K6 设置保存', '修改后显示未保存计数与「保存修改」；成功浮层并记审计日志。断网时保留修改，黄色浮层说明「恢复后自动重试」，不要求用户手动重试；恢复后自动重试并用浮层提示结果（成功为中性灰「已自动重试并保存」，仍失败为红色并保留修改）。修改阈值需二次确认。', k6(), '在设置页修改后点「保存修改」；本例保存时网络断开，10:26 恢复'), 2, 32) +
        grid(V('K7 渠道断开', '全站顶部红色横幅（写法同 G4：「查看渠道状态」只对管理员显示，本图为管理员视角），几个渠道同时异常时各一条，从上到下 Gmail、163 企业邮箱、亚马逊、Shopify、积加、17TRACK；渠道卡转「连接异常」，按邮箱或店铺各一行原因与恢复指引（Gmail 为服务账号，检查全域委派范围与邮箱状态；163 企业邮箱检查客户端授权码与网易后台的 IMAP、SMTP 与客户端登录设置，D-28），完整版另写去向：店铺邮箱「回复进入待发队列，恢复后按提交顺序自动发出」，亚马逊与积加「已批准的…排队，恢复后按顺序执行」，17TRACK「物流轨迹暂停更新，恢复后自动补查」；卡底「重新检测」与「查看调用记录」（进 P26 外部调用记录，K26，D-33 ⑧）。本图为 Gmail、163 企业邮箱、亚马逊、积加、17TRACK 同时异常（17TRACK 另画同步延迟），下方为积加、17TRACK 连接异常与恢复的站内通知与 P27 写法，以及动作映射里积加适配器标「连接异常」的小样（v2.42，D-33 ⑪）。最下方补充小样为 163 企业邮箱只有发信异常（v2.61）：收信照常，横幅「163 企业邮箱发信中断，回复暂存待发队列」，说明「09-11 10:05 起发信失败；来信照常收取。回复进入待发队列，恢复后按提交顺序自动发出。管理员、客服主管已收到通知。」；卡片异常行「amz-auto@forcome.com 发信失败（10:05 起连续 3 次）」接按行测试 SMTP 一行的指引，再写回复进待发队列，不写来信暂存；站内与钉钉通知标题同连接异常，说明以邮箱开头写横幅说明的前两句。Gmail 同一写法（名称换成 Gmail、指引为全域委派那句）；同一服务商有邮箱收信坏了时仍出「连接中断，来信暂存队列」那条。第一阶段形态见 K20 补充小样。', k7(), 'Gmail、163 企业邮箱、SP-API、Shopify、积加或 17TRACK 连续 3 次失败，或授权失效') +
             V('K8 新增店铺抽屉与校验', SPEC['K8'], k8(), '管理员在 P18 点「新增店铺」或行尾「编辑」并保存'), 2, 32) +
        grid(V('K9 放开自动发送不可用', '两类禁用分开表达：暂不满足为黄色 + 进度（「采纳率 78% / 90%」「样本 38 / 50」），自动发送三态（关 · 试运行 50% · 全量）整组置灰，悬停逐项写明全部差距（例「采纳率 78% / 90%、回归 0 / 5」，v2.50），满足后可选「试运行 50%」（R-SD-02、AC-AI-11，v2.46）；硬规则（含高风险动作、评价与反馈锁定为待审草稿）为灰色 + 锁，不可放开。', k9(), '某意图近 30 天采纳率不高于 90% 或样本少于 50；或意图含高风险动作') +
             V('K10 停用成员', SPEC['K10'], k10(), '管理员在 P20 成员行「更多」中点「停用」'), 2, 32) +
        grid(V('K11 素材库', '网格卡片，每项图文版与纯文字版成对显示，标注适用渠道与近 30 天引用次数；纯文字版按各自素材写完整英文步骤（步数与图文版一致）；上传素材后两版一起维护。', k11(), '知识库负责人打开「素材库」页签') +
             V('K12 待审核', '左侧待审核列表（每条带来源标签：FAQ 候选、✦ 缺口起草、✦ 种子起草、建议修改、人工修改（后两种 v2.50，R-KB-02、R-KB-03），按 R-KB-01 的分工分派，默认只看分给自己的；种子起草为上线前从真实邮箱回放的来信与回信起草，19-12，v2.48），右侧审核抽屉：✦ 起草的正文与依据（来源工单、缺口簇或回放的来信与回信）、归入层，以及语言、渠道、适用意图（✦ 预填）、适用店铺、负责人、有效期；正文可直接编辑，改过后主按钮由「通过」变为「改后通过」（v2.50）；「通过」或「改后通过」入库，「退回」原因必填（R-KB-03，v2.46，D-37）。① 本例为未填原因点「退回」。② 来源「建议修改」（v2.50，R-KB-02）：抽屉上方「现有 vs 建议」两栏对照（左为现有条目与版本，右为 ✦ 建议），改动处高亮（新增浅底、删去的删除线），通过后改的是原条目、版本加 1；③ 审核人改了正文，主按钮变「改后通过」。', k12(), '有分给自己的待审核条目：坐席标记的 FAQ 候选、系统自动起草的问答候选，或知识缺口的 ✦ 起草条目'), 2, 32) +
        grid(V('K13 知识缺口', '按问题聚类（与 P16 摘要卡同一口径），每簇写明出现次数、站点与语言，展开为问题、来源工单、原因、最近时间与 ✦ 草稿（「✦ 已自动起草 · 09-07 09:30」，政策规则写「待客服主管审核后生效」）；已有草稿的簇按钮「重新起草」（新草稿替换待审核里的旧草稿），另可关联已有条目或标记无需处理（R-KB-04、AC-AI-10）。② 表头「09-14 09:30 聚类 · 新增 12 类 · 已自动起草前 10 类（每周最多 10 条）」，超出上限的 2 类按钮「✦ AI 起草条目」（草稿进入待审核，审核后生效）。来源见 R-KB-04（v2.46，D-37）：无法识别意图、检查不通过且置信度极低、手动转人工选「AI 知识不足」、拒绝或抽检原因为知识错误、置信度低于 60%、修改归为改事实。', k13(), '上述来源自动加入，每周一 09:30 聚类，系统为新出现的簇自动 ✦ 起草（按簇内来信数从多到少，每周最多 10 条，R-KB-04，v2.50）；① 为赵倩 09-11 打开「知识缺口」，第一簇展开；② 为演示时刻之后（09-14 周一 10:28）超出上限的情形') +
             V('K14 素材库选择器', 'P02 点「插入图片」弹出：按工单意图推荐素材，只能单选素材库图片；卡片标题单行省略，悬停看全名；本机文件不能直接插入（R-CC、E-22）。', k14(), '邮件工单草稿点「插入图片」'), 2, 32) +
        grid(V('K15 处理规则 · 风险信号页签', SPEC['K15'], k15(), '客服主管在 P19 切到「风险信号」页签') +
             V('K16 处理规则 · 渠道内容能力页签', '两行渠道表：邮件可放素材库图片与白名单链接；亚马逊站内信只支持纯文字，插入按钮置灰并说明原因。下方为链接白名单（5 个域名，可删除），「添加域名」在行内输入，格式错误或重复时行内报错（R-CC）。下方为补充小样（v2.46，D-37）。', k16(), '客服主管在 P19 切到「渠道内容能力」页签'), 2, 32) +
        VW('K17 团队与权限 · 角色权限页签', SPEC['K17'], k17(), '管理员在 P20 切到「角色权限」页签') +
        VW('K18 审计日志的可见范围', SPEC['K18'], k18(), '非客服主管、非管理员打开 P27；或无财务权限的角色查看售后单记录') +
        VW('K19 第一阶段报表', SPEC['K19'], k19(), '第一阶段打开 P17') +
        VW('K20 第一阶段渠道卡', SPEC['K20'], k20(), '第一阶段管理员打开 P18') +
        VW('K21 处理规则 · 处理说明页签', SPEC['K21'], k21(), '客服主管在 P19 切到「处理说明」') +
        VW('K22 SLA 与工作时间', SPEC['K22'], k22(), '客服主管打开设置「SLA」') +
        VW('K23 标签库', SPEC['K23'], k23(), '客服主管打开设置「标签库」') +
        VW('K24 模板', SPEC['K24'], k24(), '客服主管打开设置「模板」') +
        VW('K25 工厂账号的抽屉与停用对接人', SPEC['K25'], k25(), '管理员在 P24 点「从钉钉添加生产厂成员」「编辑负责的 SKU」、来信邮箱旁「编辑」，或对接人行尾「更多 → 停用」') +
        VW('K26 外部调用记录', SPEC['K26'], k26(), '管理员在 P18 异常卡点「查看调用记录」，或在 P26 外部调用卡点「查看调用记录」'),
        40)
    return board('知识库、报表、设置状态', '知识库审核、素材库、沉淀审核、知识缺口、报表加载与导出、设置保存与校验、渠道断开、成员停用、设置页的非默认页签，'
                 '审计日志可见范围、第一阶段报表与渠道卡，客服主管的 SLA、标签库、模板设置页，工厂账号的抽屉与外部调用记录（K1–K26）。AI 部分的补齐 K27–K29 见「知识库、报表、设置状态 · AI 部分」（D-37，v2.47 拆出，D-38）。演示时刻 %s。' % NOW_LABEL, body, 1920, 4400)


if __name__ == '__main__':
    save('StatesAdmin.dc.html', build())
    print('ok')
