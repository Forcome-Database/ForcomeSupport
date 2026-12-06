import type { InboxTicket } from '@forcome/contracts';
import { Fragment } from 'react';
import { Alert } from '@/components/ui/alert';
import { riskBannerCopy } from './risk-banner-copy';

/**
 * 转人工原因横幅的风险信号部分（P03 中栏会话最前，原型 TicketEscalated、I29 ①；合并期待办 16）：工单因风险信号转人工时显示，
 * 写法见 risk-banner-copy.ts。右侧「查看参考草稿」随第 21 张
 */
export function RiskHandoffBanner({ head }: { head: InboxTicket['head'] }) {
  if (!head.riskHandoff) return null;
  const copy = riskBannerCopy(head.riskHandoff, head.repeatContactCount);
  if (!copy) return null;
  return (
    <div data-testid="risk-banner" data-tone={copy.tone}>
      <Alert
        tone={copy.tone}
        title={copy.title}
        description={copy.description.map((segment, i) =>
          segment.strong ? (
            <b key={i} className="font-bold">
              {segment.text}
            </b>
          ) : (
            <Fragment key={i}>{segment.text}</Fragment>
          ),
        )}
      />
    </div>
  );
}
