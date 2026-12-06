# -*- coding: utf-8 -*-
"""知识库、报表、设置状态 · AI 部分的画面函数 K27–K29（票 20，PRD v2.46，D-37）。由 build_states_admin_ai.build() 调用，画板 StatesAdminAI（v2.47 拆出，D-38）。
K27 处理规则的补充（修改类别分布、店铺单独降回、打开与升档的二次确认、熔断与恢复、发布新版后暂停、上线首日、护栏开关）·
K28 模型编辑抽屉 · K29 知识库的补充（适用意图、条目编辑、角色变体、缺口与沉淀入口）。"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui import *
from data import *
from as_common import *
from common import cbox
from inbox_parts import more_menu
import build_settings as BS

W = 864
COLS = [('意图', 'left'), ('置信度阈值', 'left'), ('30 天采纳率', 'right'), ('样本数', 'right'), ('放开条件（当前 / 要求）', 'left'), ('自动发送', 'left')]
TPL = '104px 64px 100px 40px minmax(0, 1fr) 190px'


def multi_select(values):
    """多选下拉：已选项为可移除的小标签（同 build_states_admin.multi_select，避免两文件互相导入）。"""
    chips = ''.join(row(nowrap(v, 12, T['ink'], 600) + icon('x', 11, T['ink4']), 4, extra='background: %s; border-radius: 6px; padding: 1px 6px;' % T['track']) for v in values)
    return '<div style="height: 32px; box-sizing: border-box; border: 1px solid %s; border-radius: 8px; background: #ffffff; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0px 10px 0px 6px;">%s%s</div>' % (
        T['line_strong'], row(chips, 4), icon('chev_d', 14, T['ink4']))


def rule(n):
    return next(it for it in BS.INTENTS if it[0] == n)


def mini_table(rows, tones=None):
    return table(COLS, rows, TPL, dense=True, py=6, row_tones=tones)


def kv_ok(k, v, ok=True):
    ic = icon('check_c', 14, T['ok'], 2) if ok else icon('x_c', 14, T['bad'], 2)
    return row(ic + nowrap(k, 12, T['ink2'], 600) + nowrap(v, 12, T['ink3']), 6)


def fixw(h, w, align='left'):
    return '<div style="width: %dpx; flex-shrink: 0; text-align: %s;">%s</div>' % (w, align, h)


def popover(inner, w=280):
    return '<div style="width: %dpx; box-sizing: border-box; background: #ffffff; border: 1px solid %s; border-radius: 12px; box-shadow: %s; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px;">%s</div>' % (
        w, T['line'], SHADOW_MD, inner)


# ================================================================ K27 处理规则的补充
def k27_mix():
    """① 悬停采纳率旁的分布图标：近 30 天修改的类别分布（16-2 过审），一封可归多类，由 AI 归类。"""
    n = '未收到与异常'
    total, mix = EDIT_MIX[n]
    bars = ''.join(row(fixw(nowrap(k, 12, T['ink2'], 600), 44) + '<div style="flex: 1;">%s</div>' % progress(int(c * 100.0 / total), 'accent', 6) + fixw(nowrap('%d 封' % c, 12, T['ink3']), 34, 'right'), 8)
                   for k, c in mix)
    pop = popover(row(nowrap('近 30 天修改 %d 封 · 按类别' % total, 12, T['ink'], 700), 6) + bars +
                  muted('坐席改过的草稿由 AI 把差异归类（改事实、改承诺、改语气、改动作、改语言），一封可归多类；改事实的同时进知识缺口候选。', 11))
    t = mini_table([BS.intent_row(rule(n), with_mode=False)])
    return col(t + '<div style="display: flex; justify-content: flex-end; padding-right: 330px; margin-top: -4px;">%s</div>' % pop, 0)


def k27_store():
    """② 店铺单独降回（R-ST-05）：行尾「按店铺」展开，每个店铺一个开关；熔断仍按意图全局判定（17-8）。"""
    stores = ''.join(row(fixw(nowrap(s_['name'], 13, T['ink'], 600), 130) + fixw(nowrap(s_['platform'], 12, T['ink3']), 60) +
                         (row(toggle(False) + nowrap('已降回待审草稿 · 周敏 09-10 17:20', 12, T['ink3']), 8) if s_['name'] in STORE_REVERT['订单查询'] else row(toggle(True) + nowrap('跟随意图（全量）', 12, T['ink3']), 8)), 12)
                     for s_ in STORES)
    box = card(between(nowrap('订单查询 · 按店铺', 13, T['ink'], 700), nowrap('关掉的店铺只出待审草稿；熔断仍按意图全局判定', 12, T['ink3'])) + col(stores, 8), pad='10px 14px', gap=8)
    return box


def k27_confirm_open():
    """③ 打开自动发送（关 → 试运行 50%）的二次确认：写明放开条件与回归结果（17-6），记审计。"""
    body = (col(kv_ok('采纳率', '近 30 天 91%，要求 > 90%') + kv_ok('样本', '57 封，要求 ≥ 50') + kv_ok('回归', '处理说明 v2 · 硬规则层连续 5 次全部通过（最近 09-10 22:00 · 24 / 24）') +
                kv_ok('质量层', '意图、审批项、发送方式准确率与 judge 质量分不低于基线、不低于上一版 v1') +
                kv_ok('上线满 14 天', '08-17 上线，已 25 天'), 6) +
            card(col(text('打开后：', 12, T['ink'], 600) + muted('合格来信按工单号分两半，一半排队 %d 分钟后以店铺签名自动发送，另一半仍为待审草稿；自动发送的回复每天抽检。'
                                                             '满 7 天、已发 ≥ 20 封、抽检需修改 ≤ 10%% 且未熔断时提示可升全量。' % AUTO_GUARD['queue_min'], 12), 4), pad='8px 12px', gap=4))
    return dialog('打开「产品咨询」的自动发送？', body, btn('取消', 'secondary') + btn('打开试运行 50%', 'primary'), 460,
                  desc='先进入「试运行 50%」，记入审计日志。任何时候可一键降回「关」。')


def k27_confirm_up():
    """④ 试运行满足条件：行内提示「可升为全量」，点升档二次确认（17-1）。"""
    it = rule('发票与收据')
    r = BS.intent_row(it, with_mode=False)
    r[4] = row(BS.cond(('trial', '第 7 / 7 天')) + chip('可升为全量', 'success', 11, 'check'), 8)
    t = mini_table([r])
    body = col(kv_ok('试运行', '09-06 起已 7 天') + kv_ok('自动发送', '23 封，要求 ≥ 20') + kv_ok('抽检需修改', '0 / 6（0%），要求 ≤ 10%') + kv_ok('熔断', '试运行期间没有熔断'), 6)
    dlg = dialog('把「发票与收据」升为全量？', body, btn('取消', 'secondary') + btn('升为全量', 'primary'), 420, desc='升档后所有合格来信都自动发送，记入审计日志；系统不会自动升档。')
    return col(cap('演示时刻之后：09-13 试运行满 7 天') + t + '<div style="display: flex; justify-content: center;">%s</div>' % dlg, 10)


def k27_fuse():
    """⑤ 熔断后的意图行与恢复（17-8）：自动降回「关」，开关可用前要填处置说明，恢复从试运行 50% 重来。"""
    it = rule('订单查询')
    r = BS.intent_row(it, with_mode=False)
    r[4] = '<div title="24 小时内（随机抽检与人工审阅合计）需修改 4 / 11 = 36%%，超过 30%%">%s</div>' % row(icon('x_c', 14, T['bad'], 2) + nowrap('已熔断 · 10:05 · 需修改 36%', 12, T['bad'], 600), 5)
    r[5] = BS.mode_seg('关')
    t = mini_table([r], {0: 'danger'})
    body = (col(kv_ok('采纳率与样本', '近 30 天（含熔断前）94% · 205 封') + kv_ok('回归', '熔断后改了处理说明 v3，硬规则层 2 / 5 连过', False) +
                kv_ok('质量层', '连过 5 次后一并判定：准确率与 judge 质量分不低于基线、不低于上一版 v2', False), 6) +
            field('熔断原因的处置说明', textarea_box('抽检发现预计送达写成订单日期 + 5 天；已在处理说明 v3 改为取承运商预计送达。', h=56), required=True,
                  hint='写清原因和改了什么，记入审计日志') +
            muted('恢复后从「试运行 50%」重来，不直接回到全量。', 12))
    dlg = dialog('恢复「订单查询」的自动发送', body, btn('取消', 'secondary') + btn('从试运行 50% 重来', 'primary', disabled=True, reason='回归还差 3 次连过'), 460)
    return col(t + '<div style="display: flex; justify-content: center;">%s</div>' % dlg, 10)


def k27_paused():
    """⑥ 已放开的意图发布新版处理说明后：自动发送暂停，回归重新连过 5 次才恢复（R-SD-06）。"""
    it = rule('订单查询')
    r = BS.intent_row(it, with_mode=False)
    r[4] = '<div title="处理说明 v3 发布后自动发送暂停，回归连过 5 次后恢复">%s</div>' % row(icon('clock', 14, T['warn'], 2) + nowrap('暂停 · 回归 2 / 5', 12, T['warn'], 600) + BS.mini_bar(40, 40), 6)
    r[5] = BS.mode_seg('全量', '处理说明发布新版后暂停，回归连过 5 次后自动恢复原档位')
    return mini_table([r], {0: 'warning'})


def k27_day1():
    """⑦ 上线首日：12 个意图与进展回复都是「关」，采纳率与样本为空，放开条件写「上线满 14 天后可放开」（10-8、B1）。"""
    rows = []
    for n in ('订单查询', '发票与收据', '产品咨询', '修改订单'):
        it = rule(n)
        r = BS.intent_row(it, with_mode=False)
        r[2] = row(chip('样本不足', 'muted', 10) + nowrap('—', 13, T['ink4']), 6, justify='flex-end')
        r[3] = nowrap('0', 13, T['ink2'])
        if it[5][0] != 'hard':
            r[4] = row(icon('clock', 14, T['ink4']) + nowrap('上线满 14 天后可放开', 12, T['ink3']), 5)
            r[5] = BS.mode_seg('关', '上线满 14 天、样本与采纳率满足后才可打开')
        rows.append(r)
    return mini_table(rows)


def k27_guard():
    """⑧ 关闭护栏开关（17-5）的二次确认：写明近 30 天会多自动发送多少封。"""
    dlg = dialog('关闭「情绪为负面也只出待审草稿」？', muted('关闭后，情绪为负面的合格来信也会自动发送。近 30 天约有 9 封会因此改为自动发送。修改记入审计日志，保存后生效。', 13),
                 btn('取消', 'secondary') + btn('关闭', 'primary'), 420, tone='warning')
    return dlg


def k27():
    left = col(cap('① 悬停采纳率旁的分布图标（未收到与异常）') + k27_mix() +
               cap('② 订单查询行尾「按店铺」：forcome.mx 单独降回待审草稿') + k27_store() +
               cap('⑤ 熔断：订单查询 10:05 自动降回「关」，恢复要填处置说明') + k27_fuse(), 10)
    right = col(cap('③ 打开产品咨询（关 → 试运行 50%）') + '<div style="display: flex; justify-content: center;">%s</div>' % k27_confirm_open() +
                cap('④ 试运行满 7 天：行内提示「可升为全量」，点升档') + k27_confirm_up() +
                cap('⑥ 已放开的意图发布新版处理说明后') + k27_paused() +
                cap('⑦ 上线首日（局部）') + k27_day1() +
                cap('⑧ 关闭护栏开关') + '<div style="display: flex; justify-content: center;">%s</div>' % k27_guard(), 10)
    return grid(frame(left, W) + frame(right, W), 2, 32, extra='align-items: start;')


# ================================================================ K28 模型编辑抽屉（P25「编辑」）
def k28():
    """P25 行尾「编辑」打开右侧抽屉（本例为 draft 草稿）：主备模型、思考（模型默认 / 关 / 开三段，v2.60）、输出上限、时限、提示词版本、模式版本；triage / draft / check 写 R-SD-06 提示。保存进吸底栏。"""
    u = next(x for x in MODEL_USES if x[0] == 'draft')
    body = (grid(field('主模型', select_box(u[2])) +
                 field('备用模型', select_box(u[3]), hint='主模型这一封再试仍失败、或熔断打开时改用备用，备用出的草稿一律待审；可留空（写「未配置」）'), 2, 12) +
            grid(field('思考（后台）', seg(['模型默认', '关', '开'], '关'), hint='模型默认：不传思考参数，按模型自身的默认。默认值待回归比较后定；坐席在界面上触发的（换一版、让 AI 起草）固定关思考，不受此处影响') +
                 field('输出上限', input_box('4,000', suffix='tokens', mono=True), hint='开思考时不低于 8,000'), 2, 12) +
            grid(field('时限（后台单次调用）', input_box('120', suffix='秒', mono=True), hint='整条链路软上限 5 分钟；界面一档（换一版 30 秒、让 AI 起草 45 秒）只读') +
                 field('提示词版本', select_box('v9 · 09-08 刘洋'), hint='历史版本可回退，每次切换记审计'), 2, 12) +
            field('模式版本', select_box('draft-schema v4 · 结构化输出（版本、动作声明、依据）')) +
            '<div style="display: flex; gap: 8px; align-items: flex-start; background: %s; border: 1px solid %s; border-radius: 8px; padding: 8px 10px;">%s%s</div>' % (
                T['warn_bg'], T['warn_line'], icon('lock', 14, T['warn'], 2),
                text('draft 与意图相关：改主模型、提示词或模式版本后，已放开的意图自动发送暂停，各意图回归样例重新连续 5 次全部通过才恢复（R-SD-06，K27 ⑥）。', 12, T['ink2'])))
    drw = BS.drawer('编辑用途 · 草稿 draft', body, btn('取消', 'secondary') + btn('确定', 'primary'), 520, '确定后进入页面底部的保存栏，统一保存并记入审计日志。')
    return '<div style="width: %dpx; height: 680px; display: flex; justify-content: flex-end; background: %s;">%s</div>' % (W, T['canvas'], drw)


# ================================================================ K29 知识库的补充
INTENT_COUNTS = [('未收到与异常', 18), ('产品故障与使用问题', 41), ('到货问题', 12), ('产品咨询', 66), ('订单查询', 9), ('退货与退款', 14)]


def k29_filter():
    """① P16 筛选行的「意图」下拉（19-10，不加列）：多选 12 个意图，写每个意图适用的条目数；默认全部意图的条目在每个意图下都算。"""
    items = ''.join(row(cbox(n == '未收到与异常') + nowrap(n, 13, T['ink']) + spacer() + nowrap(str(c), 12, T['ink4']), 8, extra='padding: 5px 8px;') for n, c in INTENT_COUNTS)
    pop = popover(row(search_box('搜索意图', '100%', shortcut=False), 0) + col(items, 0) + muted('另 6 个意图 · 下拉滚动查看。适用意图为「全部意图」的条目在每个意图下都算。', 11) +
                  between(link('清除', 12), btn('应用', 'primary', 'sm')), 300)
    bar = between(search_box('搜索标题、正文', '220px', shortcut=False),
                  row(filter_chip('店铺') + filter_chip('语言') + filter_chip('渠道') + filter_chip('意图', '未收到与异常', True) + filter_chip('状态'), 6))
    return col(bar + '<div style="display: flex; justify-content: flex-end; padding-right: 64px; margin-top: -4px;">%s</div>' % pop, 0)


def k29_edit():
    """② 新建或编辑条目的右侧抽屉（G18、R-KB-01）：层、标题、正文、适用店铺、语言、渠道、适用意图、负责人、有效期。"""
    body = (grid(field('层', select_box('政策规则'), True) + field('负责人', select_box('周敏'), True), 2, 12) +
            field('标题', input_box('物流停滞或超预计送达处理流程'), True) +
            field('正文', textarea_box('1. 轨迹停滞满 5 天，或已超过预计送达日期，视为物流异常。\n2. 先向承运商发起查件，并告知客户预计答复时间。…', h=72), True) +
            grid(field('适用店铺', multi_select(['全部店铺'])) + field('语言', multi_select(['英', '西'])), 2, 12) +
            grid(field('渠道', multi_select(['全部'])) + field('有效期', input_box('2026-12-31', mono=True), True, hint='政策规则必填；新建默认 1 年'), 2, 12) +
            field('适用意图', multi_select(['未收到与异常']), hint='默认全部意图；AI 检索按「店铺 × 语言 × 渠道 × 意图 × 有效期」过滤'))
    return BS.drawer('编辑条目', body, btn('取消', 'secondary') + btn('保存', 'primary'), 460, '保存记审计；政策规则由客服主管审核后生效。')


def k29_roles():
    """③ 角色变体（G19）：坐席只读，可在 P05 标记 FAQ 候选；售后负责人只能新建与编辑故障排查树（19-1）。"""
    agent = card(between(row(text('李婷（坐席）', 13, T['ink'], 700) + chip('只读', 'neutral', 10, 'lock'), 6), nowrap('页签：条目 · 素材库', 12, T['ink3'])) +
                 muted('没有「新建条目」，条目预览只有「查看全文」；没有待审核与知识缺口页签。要沉淀问答时在已解决工单「更多 → 标记为 FAQ 候选」（⑤）。', 12), pad='10px 14px', gap=6)
    as_ = card(between(row(text('王磊（售后负责人）', 13, T['ink'], 700) + chip('故障排查树', 'accent', 10), 6), btn('新建排查树', 'primary', 'sm', 'plus')) +
               muted('只能新建和编辑「故障排查树」层，其他层只读；待审核里只看到分给自己的排查树条目。', 12), pad='10px 14px', gap=6)
    return col(agent + as_, 8)


def k29_gap():
    """④ 知识缺口「关联已有条目」与「无需处理」（G22）：选已有条目后缺口关闭并记关联；「无需处理」5 秒撤销。"""
    picker = popover(search_box('搜索条目', '100%', value='电池', shortcut=False) +
                     col(''.join(row(cbox(i == 0) + col(nowrap(t, 13, T['ink'], 600) + nowrap(m, 11, T['ink4']), 1), 8, extra='padding: 5px 4px;')
                                 for i, (t, m) in enumerate([('MX 站电池运输说明', '政策规则 · forcome.mx · 西'), ('电池保修与更换', '政策规则 · 全部店铺 · 英 · 西')])), 0) +
                     muted('关联后这一簇缺口关闭；该条目会标「被缺口引用」，提醒负责人检查是否要补充。', 11) + between(link('取消', 12), btn('关联', 'primary', 'sm')), 320)
    ts = toast('success', '已标记无需处理 · 墨西哥站亚马逊退货退款到账时间', '这一簇缺口不再出现在本周汇总里', undo=5, remain=4)
    return row(picker + '<div style="padding-top: 140px;">%s</div>' % ts, 16, 'flex-start')


def k29_faq():
    """⑤ P05 已解决工单「更多 → 标记为 FAQ 候选」（19-9）：✦ 起草问答，坐席可改后提交，进待审核。"""
    m = more_menu(disabled={'标记解决': '工单已是已解决',
                            '合并': 'Oliver Grant 在 Forcome Direct 没有其他未关闭的工单，无可合并对象（合并仅限同店铺、同客户）'}, faq='hover')
    form = card(row(ai_badge('问答起草') + nowrap('09-10 09:05 · 依据 本工单来信与李婷的回复', 11, T['ink4']), 6) +
                field('问题', input_box('充电线插上没反应怎么办？')) +
                field('答案', textarea_box('先换一个 12V 插座并检查点烟器保险丝；仍不充电时换用其他 USB-C 线测试。其他线能充说明原装线故障，按保修寄新线。', h=56)) +
                grid(field('归入', select_box('沉淀问答')) + field('适用意图 ✦', select_box('产品故障与使用问题')), 2, 10) +
                between(muted('提交后进「待审核」，分给知识库负责人赵倩', 11), row(btn('取消', 'ghost', 'sm') + btn('提交', 'primary', 'sm'), 6)), pad='10px 14px', gap=8)
    return row(m + '<div style="flex: 1; min-width: 0px;">%s</div>' % form, 16, 'flex-start')


def k29_asset():
    """⑥ 上传素材（G21、K11）：图文版图片与步骤，逐步对应的纯文字版，适用渠道与店铺；两版一起保存。"""
    steps = [('Twist the dust cup counterclockwise and lift it off.', '已上传 step1.jpg'), ('Pull the HEPA filter straight out.', '已上传 step2.jpg'),
             ('Rinse it under cold water. No soap.', '缺图片')]
    rows_ = ''.join(row(nowrap('%d' % (i + 1), 12, T['ink3'], 700) + '<div style="flex: 1; min-width: 0px;">%s</div>' % input_box(t, h=28) +
                        (chip(st, 'neutral', 10, 'image') if st != '缺图片' else chip('缺图片', 'warning', 10, 'alert')), 8) for i, (t, st) in enumerate(steps))
    body = (field('名称', input_box('拆下并清洗 HEPA 滤芯'), True) +
            col(row(label('逐步内容') + nowrap('每一步：图文版的图片 + 纯文字版的一句（亚马逊站内信用纯文字版）', 11, T['ink4']), 8) + rows_ + link('添加一步', 12, 'plus'), 6) +
            grid(field('适用渠道', multi_select(['邮件', '亚马逊']), hint='邮件用图文版，亚马逊用纯文字版') + field('适用店铺', multi_select(['全部店铺'])), 2, 12) +
            '<div style="font-size: 12px; color: %s; display: flex; gap: 4px; align-items: center;">%s第 3 步还没有图片：图文版每一步都要有图，保存时报错</div>' % (T['bad'], icon('alert', 13, T['bad'], 2)))
    return BS.drawer('上传素材', body, btn('取消', 'secondary') + btn('保存', 'primary'), 460, '图文版与纯文字版成对保存，步数一致（R-CC）。')


def k29():
    left = col(cap('① 筛选行的「意图」下拉（P16）') + k29_filter() +
               cap('③ 角色变体') + k29_roles() +
               cap('④ 知识缺口「关联已有条目」与「无需处理」（K13）') + k29_gap() +
               cap('⑤ P05 已解决工单「更多 → 标记为 FAQ 候选」') + k29_faq(), 12)
    right = col(cap('② 新建或编辑条目') + '<div style="height: 680px; display: flex; justify-content: flex-end;">%s</div>' % k29_edit() +
                cap('⑥ 上传素材（K11「上传素材」）') + '<div style="height: 510px; display: flex; justify-content: flex-end;">%s</div>' % k29_asset(), 12)
    return grid(frame(left, W) + frame(right, W), 2, 32, extra='align-items: start;')


# ================================================================ K30 处理规则 · 动作分级页签（票 17 的 17-10，v2.48，D-39）
# 意图 × 动作 × 金额档逐格设档位（data.ACTION_TIERS）。本期两档：主管审批 · 一步确认；配置表与审批单状态机按三档设计，「自动执行」只留位置，界面不出现。
TIER_WHY = {'wait': '暂不满足升档条件，不能升为一步确认', 'lock': '永远留在主管审批，不能升档'}
TIER_TPL = '112px minmax(0, 1fr) 300px 300px 300px'
TIER_TPL_S = '84px 132px minmax(0, 1fr) 56px 72px'  # 小样里只有第一格有内容，后两档收窄


def tier_seg(active='主管审批', disabled=None, lock=False):
    """两档分段（写法同「发送方式与阈值」的自动发送三态）：主管审批 · 一步确认。disabled：置灰原因（悬停说明）；lock：永远主管审批，加锁。"""
    out = ''
    for m in TIER_LEVELS:
        on = m == active
        fg = T['ink5'] if disabled else (T['accent_ink'] if on else T['ink3'])
        box = ' background: #ffffff; border-radius: 6px; box-shadow: %s;' % SHADOW_XS if on else ''
        out += '<div style="font-size: 12px; line-height: 18px; font-weight: %d; color: %s; padding: 0px 8px; white-space: nowrap;%s">%s</div>' % (600 if on and not disabled else 500, fg, box, m)
    lk = icon('lock', 12, T['ink4'], 2) if lock else ''
    return '<div%s style="display: inline-flex; align-items: center; gap: 4px;%s"><div style="display: inline-flex; align-items: center; gap: 2px; background: %s; border-radius: 8px; padding: 2px;">%s</div>%s</div>' % (
        ' title="%s"' % disabled if disabled else '', ' cursor: not-allowed;' if disabled else '', T['subtle'] if disabled else T['track'], out, lk)


def tier_cell(c):
    if c is None:
        return na()
    if c[0] == 'lock':
        return col(tier_seg('主管审批', TIER_WHY['lock'], lock=True) + row(icon('lock', 12, T['ink4']) + nowrap('%s · 始终主管审批' % c[1], 12, T['ink3']), 4), 4)
    level, cd = c
    if cd[0] == 'up':
        line = row(icon('check_c', 14, T['ok'], 2) + nowrap(cd[1], 12, T['ok'], 600), 5)
        return col(row(tier_seg(level) + chip('可升为一步确认', 'success', 11, 'check'), 8) + line, 4)
    if cd[0] == 'on':
        return col(row(tier_seg(level) + link('降回', 12), 8) + row(icon('check_c', 14, T['accent_ink'], 2) + nowrap(cd[1], 12, T['accent_ink'], 600), 5), 4)
    if cd[0] == 'pause':  # ⑤ 发布新版处理说明后暂停（v2.50）：已升档的格暂按主管审批，回归连过 5 次后自动恢复
        why = '发布新版处理说明后暂停；「方案与审批项」连过 5 次后自动恢复一步确认，不用重新升档'
        return col(tier_seg(level, why) + '<div title="%s">%s</div>' % (why, row(icon('clock', 14, T['warn'], 2) + nowrap(cd[1], 12, T['warn'], 600) + BS.mini_bar(40, 40), 6)), 4)
    if cd[0] == 'fuse':
        return col(tier_seg(level) + '<div title="%s">%s</div>' % (TIER_FUSE['why'], row(icon('x_c', 14, T['bad'], 2) + nowrap(cd[1], 12, T['bad'], 600), 5)), 4)
    items = ''.join(row(nowrap('%s %s / %s' % (k, cur, need), 12, T['warn'], 600) + BS.mini_bar(p, 40), 6) for k, cur, need, p in cd[1])
    return col(tier_seg(level, TIER_WHY['wait']) + row(icon('alert', 14, T['warn'], 2) + items, 6), 4)


def tier_row(r, cells=None):
    n, act, how, cs = r
    return [nowrap(n, 13, T['ink'], 600), col(nowrap(act, 13, T['ink'], 600) + ellipsis(how, 12, T['ink3']), 2)] + [tier_cell(x) for x in (cells or cs)]


def tier_table(rows, tones=None, tpl=TIER_TPL):
    cols = [('意图', 'left'), ('动作', 'left')] + [(a, 'left') for a in TIER_AMOUNTS]
    return table(cols, rows, tpl, dense=True, py=8, row_tones=tones)


def k30_main():
    head = between(row(label('动作分级') + nowrap('意图 × 动作 × 金额档 · 两档：主管审批 · 一步确认（坐席确认即执行，不再经主管）', 12, T['ink3']), 8),
                   row(row(icon('lock', 12, T['ink4']) + nowrap('始终主管审批', 12, T['ink3']), 4) + row(icon('alert', 12, T['warn'], 2) + nowrap('暂不满足', 12, T['ink3']), 4) +
                       row(icon('check_c', 12, T['ok'], 2) + nowrap('可升为一步确认', 12, T['ink3']), 4), 14))
    t = tier_table([tier_row(r) for r in ACTION_TIERS])
    rule_ = row(icon('info', 14, T['ink4']) + muted('升档：该格近 30 天 ≥ 50 单，驳回与撤回合计 ≤ 5%，改动作 ≤ 10%，该意图回归的「方案与审批项」连过 5 次；满足时格内提示，由你手动升档（二次确认），系统不自动升档。'
                                                    '熔断：24 小时内待执行期间确认人撤销的超过 30%（客户又来信、降回而取消的不算），或随机抽检需更正的超过 30%（样本不足 5 单按滚动 7 天累计），'
                                                    '或执行后 7 天内客户因该动作再次来信并命中平台风险，自动降回主管审批并通知你。'
                                                    '暂停：该意图发布新版处理说明或改了会暂停自动发送的模型设置后，已升档的格暂按主管审批，「方案与审批项」连过 5 次后自动恢复，不用重新升档。'
                                                    '任一格可一键降回；降回、熔断或暂停时待执行中的单转主管审批。金额档按订单金额折算美元；超过 $300 的审批项一律主管审批，不随风险信号「高价值」的开关与阈值变。升档与降回即时生效，不进保存栏，都记入审计日志。', 12), 6, 'flex-start')
    always = card(row(icon('lock', 14, T['ink3'], 2) + text('永远留在主管审批，不能升档', 13, T['ink'], 600), 6) +
                  grid(''.join(col(nowrap(k, 12, T['ink2'], 700) + muted(v, 12), 2) for k, v in TIER_ALWAYS), 3, 16), pad='10px 16px', gap=8)
    return col(head + t + rule_ + always, 10)


def k30_confirm_up():
    """② 升档二次确认：写明升档条件逐项（当前 / 要求），记审计。"""
    body = (col(''.join(kv_ok(k, '%s，要求 %s' % (cur, need) if need else cur) for k, cur, need in TIER_UP), 6) +
            card(col(text('升档后：', 12, T['ink'], 600) + muted('这一格的审批项由坐席在草稿卡上一步确认：确认后 5 分钟待执行、可撤销，到时执行并发出回复，不再经主管。'
                                                             '你次日在「审批 · 已处理」按「一步确认」筛选，抽检量同自动发送的抽检。', 12), 4), pad='8px 12px', gap=4))
    return dialog('把「修改订单 × 改地址 × 不涉及金额」升为一步确认？', body, btn('取消', 'secondary') + btn('升为一步确认', 'primary'), 500,
                  desc='记入审计日志。任何时候可一键降回主管审批。')


def k30_on():
    """③ 升档后的格，与一键降回（5 秒撤销）。"""
    r = ACTION_TIERS[0]
    on = [('一步确认', ('on', '%s %s 升档 · %s' % (TIER_ON['by'], TIER_ON['at'], TIER_ON['day']))), None, None]
    t = tier_table([tier_row(r, on)], tpl=TIER_TPL_S)
    ts = toast('success', '已降回主管审批', '修改订单 × 改地址 × 不涉及金额：之后的审批项走主管审批，待执行中的单转主管审批', undo=5, remain=4)
    return col(t + '<div style="display: flex; justify-content: flex-end;">%s</div>' % ts, 10)


def k30_fuse():
    """④ 熔断：自动降回主管审批并通知客服主管（行首红条）。"""
    r = ACTION_TIERS[0]
    cells = [('主管审批', ('fuse', '已熔断降回 · %s · 38%%' % TIER_FUSE['at'])), None, None]
    t = tier_table([tier_row(r, cells)], {0: 'danger'}, TIER_TPL_S)
    note = banner('danger', '「修改订单 × 改地址 × 不涉及金额」已熔断，降回主管审批', '%s：%s。已通知客服主管（站内与钉钉）；之后这一格的审批项走主管审批，待执行中的 %d 单已转主管审批。' % (TIER_FUSE['at'], TIER_FUSE['why'], TIER_FUSE['moved']))
    return col(note + t, 10)


def k30_pause():
    """⑤ 暂停（v2.50）：09-12 周敏发布「修改订单」处理说明 v5 后，已升档的格暂按主管审批，回归连过 5 次后自动恢复一步确认。"""
    r = ACTION_TIERS[0]
    cells = [('一步确认', ('pause', '暂按主管审批 · 回归 %s' % TIER_PAUSE['reg'])), None, None]
    return tier_table([tier_row(r, cells)], {0: 'warning'}, TIER_TPL_S)


def k30():
    main = frame(BS.rule_tabs('动作分级') + k30_main(), w=W * 2 + 32, gap=14)
    left = col(cap('② 格内提示「可升为一步确认」，点「一步确认」后二次确认') + '<div style="display: flex; justify-content: center;">%s</div>' % k30_confirm_up(), 10)
    right = col(cap('③ 升档后：格内写升档人、时刻、近 24 小时单量、撤销数与抽检需更正（没有抽检时写「—」），「降回」一键生效，5 秒内可撤销') + k30_on() +
                cap('④ 熔断：自动降回主管审批，行首红条，通知客服主管') + k30_fuse() +
                cap('⑤ 暂停：%s %s 发布「修改订单」处理说明 %s 后，已升档的格暂按主管审批（悬停看恢复条件）' % (TIER_PAUSE['at'], TIER_PAUSE['by'], TIER_PAUSE['ver'])) + k30_pause(), 10)
    return col(main + grid(frame(left, W) + frame(right, W), 2, 32, extra='align-items: start;'), 32)
