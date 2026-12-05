import type { AdminContacts } from '@forcome/contracts';
import { Alert } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { contactAdminState, DATA_SCOPE } from './data-scope-copy';
import { DisabledReason } from './disabled-reason';

type Admin = Pick<AdminContacts['admins'][number], 'name' | 'dept'>;

/**
 * 「联系管理员」（G7 数据范围横幅右侧的按钮）：点开浮层写「请在钉钉里联系管理员刘洋（FSH / 信息部）」，不调钉钉 JSAPI；
 * 取不到管理员（admins 为 null 或空）时置灰，悬停写原因
 */
function ContactAdminButton({ admins }: { admins: readonly Admin[] | null }) {
  const state = contactAdminState(admins);
  if ('disabledReason' in state) {
    return (
      <DisabledReason reason={state.disabledReason}>
        <Button variant="outline" size="sm" disabled>
          {DATA_SCOPE.contactAdmin}
        </Button>
      </DisabledReason>
    );
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          {DATA_SCOPE.contactAdmin}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-w-80 px-3 py-2.5 text-12 text-ink-2">
        {state.hint}
      </PopoverContent>
    </Popover>
  );
}

/**
 * G7 数据范围横幅（原型 GlobalStates G7 第 4 个小样，合并期待办 05）：打开范围外的对象时，用信息色横幅说明它属于哪个店铺、
 * 你的范围不含它、找谁开通，右侧「联系管理员」。不是错误：页面其余照常，只是不出对象的内容。
 */
export function DataScopeBanner({
  title,
  description,
  admins,
}: {
  title: string;
  description: string;
  /** 在职的管理员；取不到（接口失败）为 null */
  admins: readonly Admin[] | null;
}) {
  return (
    <Alert
      tone="info"
      title={title}
      description={description}
      action={<ContactAdminButton admins={admins} />}
    />
  );
}
