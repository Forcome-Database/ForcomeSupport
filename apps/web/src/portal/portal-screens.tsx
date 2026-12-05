import type { LoginDenialReason } from '@forcome/contracts';
import { Loader2, Lock, RefreshCw, Smartphone, WifiOff } from 'lucide-react';
import { AuthCard } from '@/components/auth-card';
import { EmptyState } from '@/components/empty-state';
import { LoginDenied } from '@/components/login-denied';
import { Button } from '@/components/ui/button';
import {
  PORTAL_FORBIDDEN_TITLE,
  PORTAL_LOGIN_FAILED,
  PORTAL_NOT_IN_DINGTALK,
  PORTAL_SIGNING_IN,
} from './portal-copy';

/*
 * 公网入口的整页画面（待办 36；协调者 2026-12-05 问 1、问 2）：都沿用 G11 / G12 登录卡片的结构（AuthCard 的 mobile：375 宽左右各留 16px），
 * 卡里的内容同主应用的被拒卡（EmptyState compact：图标、标题、说明、按钮）。公网没有登录页与首页可回：
 * G12 不放「返回登录页」，G2 不放「返回首页」；只有失败卡有「立即重试」（手机端按钮 44 / 15）。
 */

/** 免登进行中：卡片里一行转圈与「正在登录…」（同主应用的 SigningInCard） */
export function PortalSigningIn() {
  return (
    <AuthCard mobile>
      <div role="status" className="flex items-center gap-2 py-6 text-13 text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {PORTAL_SIGNING_IN}
      </div>
    </AuthCard>
  );
}

/** 免登失败（只此一种）：「登录失败：暂时连不上钉钉」与「立即重试」 */
export function PortalLoginFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <AuthCard mobile>
      <EmptyState
        icon={WifiOff}
        title={PORTAL_LOGIN_FAILED.title}
        description={PORTAL_LOGIN_FAILED.description}
        action={
          <Button variant="outline" size="touch" onClick={onRetry}>
            <RefreshCw />
            {PORTAL_LOGIN_FAILED.retry}
          </Button>
        }
        compact
      />
    </AuthCard>
  );
}

/** 不在钉钉里打开：手机图标，没有按钮 */
export function PortalNotInDingtalk() {
  return (
    <AuthCard mobile>
      <EmptyState
        icon={Smartphone}
        title={PORTAL_NOT_IN_DINGTALK.title}
        description={PORTAL_NOT_IN_DINGTALK.description}
        compact
      />
    </AuthCard>
  );
}

/** 停用、没有角色（G12，同主应用；说明后端给出） */
export function PortalDenied({ reason, message }: { reason: LoginDenialReason; message: string }) {
  return (
    <AuthCard mobile>
      <LoginDenied reason={reason} message={message} />
    </AuthCard>
  );
}

/** 有角色但不对口（G2 公网越权）：「没有访问权限」，说明后端按能力矩阵算出 */
export function PortalForbidden({ message }: { message: string }) {
  return (
    <AuthCard mobile>
      <EmptyState icon={Lock} title={PORTAL_FORBIDDEN_TITLE} description={message} compact />
    </AuthCard>
  );
}
