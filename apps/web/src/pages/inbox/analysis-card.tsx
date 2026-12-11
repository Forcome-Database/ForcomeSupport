import {
  intentLabels,
  intents,
  sentimentLabels,
  type InboxTicket,
  type Intent,
} from '@forcome/contracts';
import { Check, Pencil } from 'lucide-react';
import { useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { ANALYSIS } from './analysis-copy';
import {
  analysisCollapsed,
  analysisMeta,
  analysisOpenByDefault,
  intentValue,
  languageValue,
  riskValues,
  secondaryValue,
  sendModeWords,
  urgencyValue,
  type AnalysisValue,
} from './analysis-words';
import { ContextCard } from './inbox-context';

/*
 * 收件箱右栏「✦ AI 分析」卡（PRD R-AI-02「P01–P03 通用」、P01–P03 右栏；原型 Main、TicketEmail、TicketEscalated 的 ai_analysis()
 * 与 StatesInboxAI I26 ③；合并期待办 18）：放在「工单信息」之后。写的是工单最近一封客户来信的分析：意图（带「改」）与依据的原文、次意图、
 * 情绪 · 语言、风险信号与原文片段及命中来源、紧急度与截止日期；分隔线下写发送方式与理由——本张只有转人工（N-C4 过渡），待审草稿、
 * 自动发送的理由随第 21 张。P01 默认展开，P02、P03 默认折叠，标题行写「负面 · 平台风险 · 09-10 11:15」。还没分析的不出这张卡。
 * 改意图（I26 ③）：点「改」出 12 个意图的下拉（宽 220，表头「改意图 · 标签、筛选与报表立即按新值」），当前的打勾，模型判的写灰字
 * 「模型判定」；选了立即提交（记审计，标签、筛选与报表按新值），草稿卡顶部的「按新意图重新起草」随第 22 张。
 */

const VALUE_TONE = {
  muted: 'text-subtle-foreground',
  danger: 'text-destructive-text',
} as const;

/** 卡里的一行（原型 ai_row()）：左侧 60 宽的标签，右侧 600 的值，值下方可带 11 号灰字（原文片段、命中来源） */
function Row({ label, children, testId }: { label: string; children: ReactNode; testId: string }) {
  return (
    <div className="flex items-baseline gap-2.5 text-12 leading-normal" data-testid={testId}>
      <div className="w-15 shrink-0 whitespace-nowrap text-muted-foreground">{label}</div>
      <div className="min-w-0 flex-1 font-semibold text-foreground">{children}</div>
    </div>
  );
}

function Sub({ children }: { children: ReactNode }) {
  return <div className="text-11 leading-[1.45] font-normal text-muted-foreground">{children}</div>;
}

function Value({ value }: { value: AnalysisValue }) {
  return (
    <div className={cn(value.tone && VALUE_TONE[value.tone])}>
      {value.text}
      {value.suffix && <span className="font-normal">{value.suffix}</span>}
      {value.sub && <Sub>{value.sub}</Sub>}
    </div>
  );
}

/** 下拉与上方内容的间距（与 `DropdownMenuContent` 的默认一致） */
const MENU_GAP = 6;

/**
 * I26 ③ 改意图的下拉：12 个意图各一行，当前的打勾，模型判的写「模型判定」。
 * 在「意图」一格（意图、改后的说明、原文片段）下方展开，不压住原文片段（原型画在这几行下面）：打开时量出这一格
 * 比「改」低多少，加到 sideOffset 上；下方放不下时组件照常翻到上方。
 */
function IntentMenu({
  current,
  model,
  pending,
  below,
  onChange,
}: {
  current: Intent | null;
  model: Intent | null;
  pending: boolean;
  below: RefObject<HTMLDivElement | null>;
  onChange: (intent: Intent) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [offset, setOffset] = useState(MENU_GAP);
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        const t = trigger.current?.getBoundingClientRect();
        const b = below.current?.getBoundingClientRect();
        if (open && t && b) setOffset(Math.max(MENU_GAP, b.bottom - t.bottom + MENU_GAP));
      }}
    >
      <DropdownMenuTrigger
        ref={trigger}
        disabled={pending}
        data-testid="analysis-change-intent"
        className="ml-1.5 inline-flex items-center gap-1 rounded-sm text-12 font-medium whitespace-nowrap text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50"
      >
        {ANALYSIS.change}
        <Pencil aria-hidden className="size-3.5" strokeWidth={1.75} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        sideOffset={offset}
        className="w-55"
        data-testid="analysis-intent-menu"
      >
        <div className="px-2.5 pt-1 pb-1.5 text-12 font-semibold text-muted-foreground">
          {ANALYSIS.menuTitle}
        </div>
        {intents.map((intent) => (
          <DropdownMenuItem
            key={intent}
            onSelect={() => {
              if (intent !== current) onChange(intent);
            }}
            data-testid="analysis-intent-option"
            data-intent={intent}
            className={cn('py-1.25 text-13', intent === current && 'text-foreground')}
          >
            <span className="flex w-3.5 shrink-0 justify-center">
              {intent === current && (
                <Check aria-hidden className="size-3.5 text-primary-text" strokeWidth={2} />
              )}
            </span>
            {intentLabels[intent]}
            {intent === model && (
              <span className="text-11 font-normal whitespace-nowrap text-subtle-foreground">
                {ANALYSIS.modelPick}
              </span>
            )}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 情绪的圆点（原型 sentiment()：负面红、中性灰、正面绿，7px） */
const SENTIMENT_DOT = {
  negative: 'bg-destructive',
  neutral: 'bg-subtle-foreground',
  positive: 'bg-success',
} as const;

export interface IntentControl {
  readonly pending: boolean;
  readonly onChange: (messageId: string, intent: Intent) => void;
}

export function AnalysisCard({
  detail,
  intentControl,
}: {
  detail: InboxTicket;
  /** 改意图（有处理工单能力的成员）；不给时不出「改」 */
  intentControl?: IntentControl;
}) {
  const intentBlock = useRef<HTMLDivElement>(null);
  const analysis = detail.analysis;
  if (!analysis) return null;
  const intent = intentValue(analysis);
  const language = languageValue(analysis);
  const send = sendModeWords(detail.ticket.status, detail.handoff);
  const meta = (
    <span className="truncate text-11 whitespace-nowrap text-subtle-foreground">
      {analysisMeta(analysis)}
    </span>
  );
  return (
    <ContextCard
      key={analysis.messageId}
      title={ANALYSIS.title}
      ai
      extra={meta}
      collapsedExtra={
        <span
          className="truncate text-11 whitespace-nowrap text-subtle-foreground"
          data-testid="analysis-collapsed"
        >
          {analysisCollapsed(analysis)}
        </span>
      }
      defaultOpen={analysisOpenByDefault(detail.ticket.channel, detail.ticket.status)}
      testId="inbox-analysis"
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-col gap-1">
          <Row label={ANALYSIS.rows.intent} testId="analysis-intent">
            <div ref={intentBlock}>
              <div className="flex items-center">
                <span className="whitespace-nowrap">{intent.text}</span>
                {intentControl && (
                  <IntentMenu
                    current={analysis.intent}
                    model={analysis.modelIntent}
                    pending={intentControl.pending}
                    below={intentBlock}
                    onChange={(next) => intentControl.onChange(analysis.messageId, next)}
                  />
                )}
              </div>
              {intent.note && (
                <div
                  className="text-11 font-normal text-muted-foreground"
                  data-testid="analysis-corrected"
                >
                  {intent.note}
                </div>
              )}
              {intent.sub && <Sub>{intent.sub}</Sub>}
            </div>
          </Row>
          <Row label={ANALYSIS.rows.secondary} testId="analysis-secondary">
            <Value value={secondaryValue(analysis)} />
          </Row>
          <Row label={ANALYSIS.rows.sentimentLanguage} testId="analysis-sentiment">
            <div className="flex items-center gap-1">
              <span className="inline-flex items-center gap-1.25">
                <span
                  aria-hidden
                  className={cn('size-1.75 rounded-full', SENTIMENT_DOT[analysis.sentiment])}
                />
                <span className="font-normal text-ink-2">
                  {sentimentLabels[analysis.sentiment]}
                </span>
              </span>
              {language && <span className="whitespace-nowrap">{language}</span>}
            </div>
          </Row>
          <Row label={ANALYSIS.rows.risk} testId="analysis-risk">
            <div className="flex flex-col gap-1">
              {riskValues(analysis).map((value, i) => (
                <Value key={i} value={value} />
              ))}
            </div>
          </Row>
          <Row label={ANALYSIS.rows.urgency} testId="analysis-urgency">
            <Value value={urgencyValue(analysis)} />
          </Row>
        </div>
        {send && (
          <div
            className="flex flex-col gap-0.5 border-t border-border-soft pt-2"
            data-testid="analysis-send"
          >
            <div className="text-12 font-semibold text-ink-2">{send.title}</div>
            {send.reason && (
              <div className="text-12 leading-normal text-muted-foreground">{send.reason}</div>
            )}
          </div>
        )}
      </div>
    </ContextCard>
  );
}
