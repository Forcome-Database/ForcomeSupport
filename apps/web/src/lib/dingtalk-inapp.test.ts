import { describe, expect, it } from 'vitest';
import { isInDingtalk, requestAuthCodeWith, type DingtalkJsapi } from './dingtalk-inapp';

/* 钉钉内免登（G11，待办 05）：认出钉钉的内置浏览器、按 JSAPI 取免登码 */

const PARAMS = { corpId: 'dingfakecorp', clientId: 'dingfakeclient' };

describe('认出钉钉里打开', () => {
  it('看浏览器标识里的 DingTalk（手机端与桌面端都有）', () => {
    expect(
      isInDingtalk(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 AliApp(DingTalk/7.6.0) com.laiwang.DingTalk/1',
      ),
    ).toBe(true);
    expect(
      isInDingtalk(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 dingtalk-win/1.0.0 nw(0.14.7) DingTalk(7.6.0) Mojo/1.0.0 Native AppType(release) Channel/201200',
      ),
    ).toBe(true);
    expect(
      isInDingtalk(
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
      ),
    ).toBe(false);
  });
});

describe('取免登码', () => {
  it('新版 dd.requestAuthCode({ corpId, clientId })：返回 code', async () => {
    const seen: unknown[] = [];
    const dd: DingtalkJsapi = {
      requestAuthCode: (options) => {
        seen.push({ corpId: options.corpId, clientId: options.clientId });
        options.success({ code: 'code-1' });
      },
    };
    await expect(requestAuthCodeWith(dd, PARAMS)).resolves.toBe('code-1');
    expect(seen).toEqual([PARAMS]);
  });

  it('老版本钉钉只有 dd.runtime.permission.requestAuthCode({ corpId })', async () => {
    const dd: DingtalkJsapi = {
      runtime: {
        permission: { requestAuthCode: (options) => options.onSuccess({ code: 'code-2' }) },
      },
    };
    await expect(requestAuthCodeWith(dd, PARAMS)).resolves.toBe('code-2');
  });

  it('先等 dd.ready 再取', async () => {
    let ready: (() => void) | null = null;
    const dd: DingtalkJsapi = {
      ready: (callback) => {
        ready = callback;
      },
      requestAuthCode: (options) => options.success({ code: 'code-3' }),
    };
    const code = requestAuthCodeWith(dd, PARAMS);
    expect(ready).not.toBeNull();
    ready!();
    await expect(code).resolves.toBe('code-3');
  });

  it('钉钉报错、没给 code、两个接口都没有：失败', async () => {
    await expect(
      requestAuthCodeWith({ requestAuthCode: (options) => options.fail({ errorCode: 3 }) }, PARAMS),
    ).rejects.toThrow();
    await expect(
      requestAuthCodeWith({ requestAuthCode: (options) => options.success({ code: '' }) }, PARAMS),
    ).rejects.toThrow();
    await expect(requestAuthCodeWith({}, PARAMS)).rejects.toThrow();
  });
});
