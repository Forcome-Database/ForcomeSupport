# -*- coding: utf-8 -*-
"""StatesInboxAI.dc.html —— 收件箱与工单状态 · AI 部分 I25–I34（票 20，D-37；v2.47 从 StatesInbox 拆出，编号不变，D-38；I34 一步确认 v2.48，D-39）。
I25 的画面函数在 build_states_inbox.py（与 I22–I24 共用部件），I26–I34 在 states_inbox_ai.py。"""
import sys, os
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ui import *
from data import *
from inbox_parts import *
import build_states_inbox as BSI
import states_inbox_ai as SAI

VW = BSI.VW


def build():
    pairs = [(BSI.i25(), SAI.i26()), (SAI.i27(), SAI.i28()), (SAI.i29(), SAI.i30()), (SAI.i31(), col(SAI.i32() + SAI.i33(), 36)), (SAI.i34(), '')]
    rows_ = ''.join(grid(l_ + r_, template='%dpx %dpx' % (VW, VW), gap=32, extra='align-items: start;') for l_, r_ in pairs)
    leg = row(state('待审草稿') + state('待审批') + state('转人工') + sla('5h 40m', 'warning') + sla('0h 55m', 'danger'), 6)
    return board('收件箱与工单状态 · AI 部分',
                 'I25–I34：拒绝与转人工原因、草稿审阅的补充、提交审批与撤销（赶不上 SLA 时一并发出进展回复）、自动发送的排队截下与抽检、转人工原因与参考草稿、草稿的特殊情形、回复检查、用中文修改、单号回传与已归档来信、一步确认（动作分级，v2.48）'
                 '（票 20，D-37；v2.47 从「收件箱与工单状态」拆出，编号不变，D-38）。画面数据取自 data.py，演示时刻 %s。' % NOW_LABEL,
                 col(rows_, 36), 1920, 800, leg)


if __name__ == '__main__':
    save('StatesInboxAI.dc.html', build())
    print('ok')
