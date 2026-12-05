import { NO_TABS_YET, PAGE_DESCRIPTION, PAGE_TITLE } from './p19-copy';
import { SettingsHeader, SettingsLayout } from './settings-layout';

/**
 * P19 设置 · 处理规则（原型画板 SettingsRules；PRD 4.1、P19）：待办 05 只搭页头（标题与说明）与页签的位置。
 * 五个页签（发送方式与阈值、风险信号、渠道内容能力、处理说明、动作分级）与底部保存栏由后续待办接上；接上之前页内只写一行说明
 */
export function RulesPage() {
  return (
    <SettingsLayout>
      <SettingsHeader title={PAGE_TITLE} description={PAGE_DESCRIPTION} />
      <p className="text-13 text-muted-foreground" data-testid="rules-no-tabs">
        {NO_TABS_YET}
      </p>
    </SettingsLayout>
  );
}
