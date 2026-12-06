import { handoffBanner, type InboxHandoff } from '@forcome/contracts';
import type { ReactNode } from 'react';
import { Alert } from '@/components/ui/alert';

/*
 * 转人工原因横幅（原型 StatesInboxAI I29 ①「标题一行 + 原因一行，每种系统原因一种写法」，TicketEscalated 中栏顶部；合并期待办 15）：
 * 共用组件，P03 收件箱中栏用，之后 P05 等要写转人工原因的地方照用。写法全在 contracts 的 handoffBanner（逐字照原型），
 * 这里只按色调交给页内横幅 Alert（原型 banner()），原文片段里命中的词加粗（strong，第 16 张）。第 15 张接短路的几种（生产厂来信、
 * 其他供应商来信、无法处理的内容），第 16 张接风险信号，意图规则等其余系统原因随第 18 张补进 handoffBanner；没有写法的原因不显示横幅。
 * repeatContactCount 是工单的重复联系次数（「另：重复联系 1 次」）。action 是横幅右侧的操作（I29 ②「查看参考草稿」，第 18 张接上）。
 */
export function HandoffBanner({
  handoff,
  repeatContactCount = 0,
  action,
}: {
  handoff: InboxHandoff | null;
  repeatContactCount?: number;
  action?: ReactNode;
}) {
  const banner = handoff ? handoffBanner(handoff, { repeatContactCount }) : null;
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
