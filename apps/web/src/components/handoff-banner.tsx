import { handoffBanner, type InboxHandoff } from '@forcome/contracts';
import type { ReactNode } from 'react';
import { Alert } from '@/components/ui/alert';

/*
 * 转人工原因横幅（原型 StatesInboxAI I29 ①「标题一行 + 原因一行，每种系统原因一种写法」，TicketEscalated 中栏顶部；合并期待办 15）：
 * 共用组件，P03 收件箱中栏用，之后 P05 等要写转人工原因的地方照用。写法全在 contracts 的 handoffBanner（逐字照原型），
 * 这里只按色调交给页内横幅 Alert（原型 banner()）。本张接短路的几种（生产厂来信、其他供应商来信、无法处理的内容），
 * 风险信号与其余系统原因随第 16、18 张补进 handoffBanner；没有写法的原因不显示横幅。
 * action 是横幅右侧的操作（I29 ②「查看参考草稿」，第 18 张接上）。
 */
export function HandoffBanner({
  handoff,
  action,
}: {
  handoff: InboxHandoff | null;
  action?: ReactNode;
}) {
  const banner = handoff ? handoffBanner(handoff) : null;
  if (!banner) return null;
  return (
    <div data-testid="handoff-banner" data-tone={banner.tone}>
      <Alert tone={banner.tone} title={banner.title} description={banner.detail} action={action} />
    </div>
  );
}
