import { describe, expect, it } from 'vitest';
import {
  PORTAL_PROBES,
  portalBundleApiProblems,
  portalProbeProblems,
  UPSTREAM_MARK,
} from './portal-site.mjs';

/*
 * 公网站点的白名单核对（待办 36，ADR 0003 修订（第 26 片落地））：deploy/portal-check.mjs 起一个公网站点、api 换成会回显路径的替身，
 * 逐个请求 PORTAL_PROBES，用 portalProbeProblems 判定。这里核对判定本身。
 */

const PAGE =
  '<!doctype html><div id="root"></div><script src="/portal-assets/portal-abc.js"></script>';
const HEADERS = {
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-cache',
};

function probe(path) {
  const found = PORTAL_PROBES.find((p) => p.path === path);
  if (!found) throw new Error(`PORTAL_PROBES 里没有 ${path}`);
  return found;
}

describe('探测清单', () => {
  it('放行的：根路径、两组页面、portal.html 与三组接口', () => {
    const allowed = PORTAL_PROBES.filter((p) => p.expect !== 'blocked').map((p) => p.path);
    expect(allowed).toEqual(
      expect.arrayContaining([
        '/',
        '/factory',
        '/approve/AP-20260911-001',
        '/portal.html',
        '/api/factory/orders',
        '/api/mobile/approvals',
        '/api/portal/auth/session',
      ]),
    );
  });

  it('不放行的：主应用的页面与资源、内网接口、健康检查、接口文档、开发登录、前缀相近与路径穿越', () => {
    const blocked = PORTAL_PROBES.filter((p) => p.expect === 'blocked').map((p) => p.path);
    expect(blocked).toEqual(
      expect.arrayContaining([
        '/index.html',
        '/login',
        '/api/health',
        '/api/openapi.json',
        '/api/me',
        '/api/dev/login',
        '/api/auth/dingtalk-inapp',
        '/api/portal',
        '/api/factoryx',
        '/factoryx',
        '/api/factory/../me',
        '/api/factory/%2e%2e/me',
        '/api/mobile/..%2fme',
      ]),
    );
  });
});

describe('portalProbeProblems', () => {
  it('页面：200、是 portal.html（引用 /portal-assets/）、每次校验，带安全响应头', () => {
    expect(
      portalProbeProblems(probe('/factory'), { status: 200, headers: HEADERS, body: PAGE }),
    ).toEqual([]);
    expect(
      portalProbeProblems(probe('/factory'), {
        status: 200,
        headers: HEADERS,
        body: '<div id="root"></div><script src="/assets/index-1.js"></script>',
      }),
    ).toEqual(['/factory：不是公网入口的页面（portal.html）']);
    expect(
      portalProbeProblems(probe('/factory'), {
        status: 200,
        headers: { ...HEADERS, 'x-frame-options': undefined },
        body: PAGE,
      }),
    ).toEqual(['/factory：缺 X-Frame-Options: DENY']);
  });

  it('接口：转给 api，转过去的路径原样不变', () => {
    expect(
      portalProbeProblems(probe('/api/mobile/approvals'), {
        status: 200,
        headers: HEADERS,
        body: `${UPSTREAM_MARK}/api/mobile/approvals`,
      }),
    ).toEqual([]);
    expect(
      portalProbeProblems(probe('/api/mobile/approvals'), {
        status: 404,
        headers: HEADERS,
        body: '',
      }),
    ).toEqual(['/api/mobile/approvals：应转给 api，实际 404']);
  });

  it('接口：转过去的路径经 api 规整后跑出了三组前缀，算穿越', () => {
    expect(
      portalProbeProblems(probe('/api/mobile/approvals'), {
        status: 200,
        headers: HEADERS,
        body: `${UPSTREAM_MARK}/api/mobile/../me`,
      }),
    ).toEqual([
      '/api/mobile/approvals：转给 api 的路径是 /api/mobile/../me，规整后为 /api/me，不在白名单里',
    ]);
  });

  it('不放行：404 且没到 api', () => {
    expect(
      portalProbeProblems(probe('/api/me'), { status: 404, headers: HEADERS, body: '' }),
    ).toEqual([]);
    expect(
      portalProbeProblems(probe('/api/me'), {
        status: 200,
        headers: HEADERS,
        body: `${UPSTREAM_MARK}/api/me`,
      }),
    ).toEqual(['/api/me：应为 404，实际 200（转给了 api）']);
    expect(
      portalProbeProblems(probe('/index.html'), { status: 200, headers: HEADERS, body: PAGE }),
    ).toEqual(['/index.html：应为 404，实际 200']);
  });
});

describe('portalBundleApiProblems：公网入口的脚本里只出现三组接口前缀', () => {
  it('只有 /api/portal/auth、/api/factory、/api/mobile 时没有问题', () => {
    expect(
      portalBundleApiProblems(
        'portal-abc.js',
        'fetch("/api/portal/auth/session");x="/api/mobile/approvals";y=`/api/factory/${id}`',
      ),
    ).toEqual([]);
  });

  it('出现内网接口的路径时列出来', () => {
    expect(
      portalBundleApiProblems('portal-abc.js', 'a="/api/tickets";b="/api/me";c="/api/mobile/x"'),
    ).toEqual(['portal-abc.js 里有内网接口的路径：/api/me、/api/tickets']);
  });
});
