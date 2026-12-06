import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ExecutionFailedBadge, TicketSourceLabel, TicketStatusBadge } from './ticket-badges';

/*
 * P04 来源列（PRD P04「来源（非客户时显示徽标）」，原型 p1_row 与 source_badge()，待办 10）：
 * 客户只写「客户」；生产厂、其他供应商为 flow 色调徽标，分别带工厂、货车图标。
 */

describe('来源标注', () => {
  it('客户只写「客户」（最淡的次要色），没有徽标', () => {
    const html = renderToString(<TicketSourceLabel source="customer" />);
    expect(html).toContain('>客户<');
    expect(html).toContain('text-subtle-foreground');
    expect(html).not.toContain('data-slot="badge"');
  });

  it('生产厂、其他供应商为 flow 徽标，图标在文字之前', () => {
    for (const [source, label, icon] of [
      ['producer', '生产厂', 'lucide-factory'],
      ['other_supplier', '其他供应商', 'lucide-truck'],
    ] as const) {
      const html = renderToString(<TicketSourceLabel source={source} />);
      expect(html).toContain('data-slot="badge"');
      expect(html).toContain('bg-flow-soft');
      expect(html).toMatch(new RegExp(`${icon}.*</svg>${label}</span>`));
    }
  });
});

/*
 * 等外部与执行失败（I24 ①，合并期待办 14）：队列行与工单标题区写「等外部 · 在等谁」，P04 状态列只写「等外部」（不传在等谁）；
 * 执行失败为危险色浅底、带警示图标的「执行失败」。
 */
describe('等外部与执行失败', () => {
  it('传了在等谁写「等外部 · 承运商查件」，不传只写「等外部」；别的状态不受影响', () => {
    expect(
      renderToString(<TicketStatusBadge status="awaiting_external" waitingOn="carrier_inquiry" />),
    ).toContain('>等外部 · 承运商查件<');
    expect(renderToString(<TicketStatusBadge status="awaiting_external" />)).toContain('>等外部<');
    expect(
      renderToString(<TicketStatusBadge status="awaiting_customer" waitingOn="carrier_inquiry" />),
    ).toContain('>等客户<');
  });

  it('「执行失败」：危险色徽标，图标在文字之前', () => {
    const html = renderToString(<ExecutionFailedBadge />);
    expect(html).toContain('bg-destructive-soft');
    expect(html).toMatch(/lucide-circle-alert.*<\/svg>执行失败<\/span>/);
  });
});
