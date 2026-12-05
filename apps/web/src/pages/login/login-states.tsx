import { loginFailureDescriptions } from '@forcome/contracts';
import { ChevronLeft, Loader2 } from 'lucide-react';
import { AuthCard } from '@/components/auth-card';
import { LoginDenied } from '@/components/login-denied';
import { Button } from '@/components/ui/button';
import { LoginFailedError, type LoginDeniedError } from '@/lib/api';
import { showError } from '@/lib/notify';
import { BACK_TO_LOGIN, LOGIN_ACTION, SIGNING_IN } from './login-copy';

/*
 * 扫码登录回调页（login-callback.tsx）与钉钉内免登（login-page.tsx）共用的三种画面：换会话期间的「正在登录…」（G11 · G12
 * 补充小样③）、被拒（G12，按钮「返回登录页」）、失败浮层（补充小样④：回到二维码并弹「登录失败：<原因>」，说明照原因）。
 */

/** 登录失败的浮层，同一时间只留一条 */
const LOGIN_ERROR_TOAST = 'dingtalk-login';

/** 换会话期间：卡片里一行转圈与「正在登录…」 */
export function SigningInCard() {
  return (
    <AuthCard>
      <div role="status" className="flex items-center gap-2 py-6 text-13 text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {SIGNING_IN}
      </div>
    </AuthCard>
  );
}

/** 被拒（G12）：被拒的说明与「返回登录页」 */
export function LoginDeniedCard({
  denied,
  onBack,
}: {
  denied: LoginDeniedError;
  onBack: () => void;
}) {
  return (
    <AuthCard wide>
      <LoginDenied
        reason={denied.reason}
        message={denied.message}
        action={
          // 三种被拒都是「返回登录页」（原型 G12）
          <Button variant="outline" onClick={onBack}>
            <ChevronLeft />
            {BACK_TO_LOGIN}
          </Button>
        }
      />
    </AuthCard>
  );
}

/** 换会话失败的浮层（G5「登录失败：<原因>」，不给重试，下一步是重新扫码） */
export function showLoginFailed(error: unknown): void {
  showError({
    id: LOGIN_ERROR_TOAST,
    action: LOGIN_ACTION,
    error,
    description:
      error instanceof LoginFailedError
        ? loginFailureDescriptions[error.reason]
        : loginFailureDescriptions.dingtalk_unavailable,
  });
}
