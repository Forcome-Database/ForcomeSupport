import {
  AI_UNAVAILABLE_BANNER,
  aiUnprocessedDetail,
  handoffBanner,
  type InboxHandoff,
} from '@forcome/contracts';
import type { ReactNode } from 'react';
import { Alert } from '@/components/ui/alert';

/*
 * 转人工原因横幅（原型 StatesInboxAI I29 ①「标题一行 + 原因一行，每种系统原因一种写法」，TicketEscalated 中栏顶部；合并期待办 15）：
 * 共用组件，P03 收件箱中栏用，之后 P05 等要写转人工原因的地方照用。写法全在 contracts 的 handoffBanner（逐字照原型），
 * 这里只按色调交给页内横幅 Alert（原型 banner()），原文片段里命中的词加粗（strong，第 16 张）。第 15 张接短路的几种（生产厂来信、
 * 其他供应商来信、无法处理的内容），第 16 张接风险信号，第 18 张接意图规则、无法识别意图、上线前来信与 AI 未处理，第 21 张接检查不通过
 * 且置信度极低；没有写法的原因（坐席手动转人工的几种）不显示横幅。repeatContactCount 是工单的重复联系次数（「另：重复联系 1 次」）。
 * action 是横幅右侧的操作（I29 ②「查看参考草稿」，第 21 张）。
 * AI 暂不可用时（AC-AI-15）中栏顶部另有 AiUnavailableBanner，AI 未处理的明细写在它下面，这里不再重复（aiUnavailable）。
 */
export function HandoffBanner({
  handoff,
  repeatContactCount = 0,
  action,
  aiUnavailable = false,
}: {
  handoff: InboxHandoff | null;
  repeatContactCount?: number;
  action?: ReactNode;
  /** AI 暂不可用的横幅正在显示：AI 未处理的明细由它写，这里不出 */
  aiUnavailable?: boolean;
}) {
  const hidden = aiUnavailable && handoff?.reason === 'ai_unprocessed';
  const banner = handoff && !hidden ? handoffBanner(handoff, { repeatContactCount }) : null;
  if (!banner) return null;
  const { detail, strong } = banner;
  return (
    <div data-testid="handoff-banner" data-tone={banner.tone}>
      <Alert
        tone={banner.tone}
        title={banner.title}
        description={
          strong ? (
            <>
              {detail.slice(0, strong[0])}
              <b className="font-bold">{detail.slice(strong[0], strong[1])}</b>
              {detail.slice(strong[1])}
            </>
          ) : (
            detail
          )
        }
        action={action}
      />
    </div>
  );
}

/**
 * 「AI 暂不可用」黄色横幅（AC-AI-15、原型 StatesInbox I4 ①）：主备模型都不可用连续超过 10 分钟时在中栏顶部显示，标题逐字照原型；
 * 当前工单是 AI 未处理的，下面接这封来信起草失败的明细（contracts aiUnprocessedDetail）
 */
export function AiUnavailableBanner({ handoff }: { handoff: InboxHandoff | null }) {
  const detail = handoff ? aiUnprocessedDetail(handoff) : null;
  return (
    <div data-testid="ai-unavailable-banner">
      <Alert tone="warning" title={AI_UNAVAILABLE_BANNER} description={detail ?? undefined} />
    </div>
  );
}
