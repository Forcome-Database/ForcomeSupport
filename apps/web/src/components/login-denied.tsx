import { loginDenialTitles, type LoginDenialReason } from '@forcome/contracts';
import { Lock, Smartphone, User, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { EmptyState } from './empty-state';

/** 各种被拒画面的图标（原型 deny() 的 user、lock、phone）；标题与说明的文案在 contracts */
const ICONS: Record<LoginDenialReason, LucideIcon> = {
  no_role: User,
  disabled: Lock,
  factory_portal_only: Smartphone,
};

/**
 * 登录被拒（G12，原型 deny()）：放在登录卡片里，图标、标题、后端给的说明与按钮。开发登录页与钉钉扫码登录页（05）共用。
 */
export function LoginDenied({
  reason,
  message,
  action,
}: {
  reason: LoginDenialReason;
  message: string;
  action?: ReactNode;
}) {
  return (
    <EmptyState
      icon={ICONS[reason]}
      title={loginDenialTitles[reason]}
      description={message}
      action={action}
      compact
    />
  );
}
