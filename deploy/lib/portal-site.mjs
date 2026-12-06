// 公网站点（deploy/web/Caddyfile.portal，Compose 的 portal 服务；待办 36，ADR 0003 修订（第 26 片落地））的白名单核对：
// 探测清单与判定。deploy/portal-check.mjs（pnpm deploy:verify）起一个公网站点、api 换成回显路径的替身后逐个请求；
// 部署脚本在 PORTAL_ENABLED=true 时对真实的 portal 服务再核对其中几项。

/** api 替身的响应体开头：后面跟着它收到的请求路径（{uri}） */
export const UPSTREAM_MARK = 'upstream ';

/** 对公网放行的接口前缀（与 Caddyfile.portal 的 @api 一致） */
const API_PREFIXES = ['/api/factory', '/api/mobile', '/api/portal/auth/'];

function underApiPrefix(pathname) {
  return (
    pathname === '/api/factory' ||
    pathname === '/api/mobile' ||
    API_PREFIXES.some((prefix) =>
      prefix.endsWith('/') ? pathname.startsWith(prefix) : pathname.startsWith(`${prefix}/`),
    )
  );
}

/**
 * @typedef {object} PortalProbe
 * @property {string} path 原样发出的请求路径（不经客户端规整：../、%2e%2e 照发）
 * @property {'page' | 'api' | 'blocked'} expect 页面（portal.html）、转给 api、不放行（404）
 */

/** @type {PortalProbe[]} */
export const PORTAL_PROBES = [
  // 放行：页面一律给 portal.html（前端路由）
  { path: '/', expect: 'page' },
  { path: '/portal.html', expect: 'page' },
  { path: '/factory', expect: 'page' },
  { path: '/factory/orders/PO-20260911-001', expect: 'page' },
  { path: '/approve', expect: 'page' },
  { path: '/approve/AP-20260911-001', expect: 'page' },
  { path: '/approve/AP-20260911-001?from=card', expect: 'page' },
  // 放行：三组接口转给 api（会话来源与前缀不符的由 api 返回 403 并记越权审计）
  { path: '/api/factory', expect: 'api' },
  { path: '/api/factory/orders', expect: 'api' },
  { path: '/api/mobile', expect: 'api' },
  { path: '/api/mobile/approvals', expect: 'api' },
  { path: '/api/mobile/approvals/AP-20260911-001?expand=1', expect: 'api' },
  { path: '/api/portal/auth/dingtalk', expect: 'api' },
  { path: '/api/portal/auth/session', expect: 'api' },
  // 不放行：主应用的页面与资源
  { path: '/index.html', expect: 'blocked' },
  { path: '/login', expect: 'blocked' },
  { path: '/tickets', expect: 'blocked' },
  { path: '/settings/team', expect: 'blocked' },
  { path: '/favicon.svg', expect: 'blocked' },
  { path: '/assets/', expect: 'blocked' },
  // 不放行：内网接口、健康检查、接口文档、开发登录、主应用的钉钉登录
  { path: '/api', expect: 'blocked' },
  { path: '/api/', expect: 'blocked' },
  { path: '/api/health', expect: 'blocked' },
  { path: '/api/openapi.json', expect: 'blocked' },
  { path: '/api/me', expect: 'blocked' },
  { path: '/api/tickets', expect: 'blocked' },
  { path: '/api/team/members', expect: 'blocked' },
  { path: '/api/audit-log', expect: 'blocked' },
  { path: '/api/dev/login', expect: 'blocked' },
  { path: '/api/dev/dingtalk/scan', expect: 'blocked' },
  { path: '/api/auth/dingtalk-inapp', expect: 'blocked' },
  { path: '/api/auth/logout', expect: 'blocked' },
  // 不放行：/api/portal 下除免登以外的路径、前缀相近的路径
  { path: '/api/portal', expect: 'blocked' },
  { path: '/api/portal/auth', expect: 'blocked' },
  { path: '/api/portal/other', expect: 'blocked' },
  { path: '/api/factoryx', expect: 'blocked' },
  { path: '/api/mobile-admin', expect: 'blocked' },
  { path: '/factoryx', expect: 'blocked' },
  { path: '/approvex/1', expect: 'blocked' },
  // 不放行：路径穿越（caddy 先解码、规整再比对白名单）
  { path: '/api/factory/../me', expect: 'blocked' },
  { path: '/api/factory/%2e%2e/me', expect: 'blocked' },
  { path: '/api/factory/%2E%2E/tickets', expect: 'blocked' },
  { path: '/api/mobile/..%2fme', expect: 'blocked' },
  { path: '/api/mobile/approvals/..%2f..%2fhealth', expect: 'blocked' },
  { path: '/api/portal/auth/../../me', expect: 'blocked' },
  { path: '/factory/../index.html', expect: 'blocked' },
  { path: '/factory/%2e%2e/login', expect: 'blocked' },
  { path: '//api/me', expect: 'blocked' },
  // 反斜杠不是路径分隔符：caddy 按前缀放行，转给 api 时编码成 %5C，api 规整后仍在前缀内（由判定核对）
  { path: '/api/factory/..\\me', expect: 'api' },
];

/**
 * 判定一次探测的响应。页面与转给 api 的都要带安全响应头；不放行的要 404 且没到 api。
 * @param {PortalProbe} probe
 * @param {{ status: number, headers: Record<string, string | undefined>, body: string }} response
 * @returns {string[]} 问题（空为通过）
 */
export function portalProbeProblems(probe, response) {
  const problems = [];
  const reachedApi = response.body.startsWith(UPSTREAM_MARK);
  if (probe.expect === 'blocked') {
    if (response.status !== 404 || reachedApi) {
      problems.push(
        `${probe.path}：应为 404，实际 ${response.status}${reachedApi ? '（转给了 api）' : ''}`,
      );
    }
    return problems;
  }
  if (probe.expect === 'api') {
    if (!reachedApi) {
      problems.push(`${probe.path}：应转给 api，实际 ${response.status}`);
      return problems;
    }
    const forwarded = response.body.slice(UPSTREAM_MARK.length).trim();
    // api（Node）按 WHATWG URL 规整路径：规整后仍要在三组前缀之内
    const normalized = new URL(forwarded, 'http://api').pathname;
    if (!underApiPrefix(normalized)) {
      problems.push(
        `${probe.path}：转给 api 的路径是 ${forwarded}，规整后为 ${normalized}，不在白名单里`,
      );
    }
  } else {
    if (response.status !== 200) {
      problems.push(`${probe.path}：应为公网入口的页面，实际 ${response.status}`);
      return problems;
    }
    if (!response.body.includes('/portal-assets/')) {
      problems.push(`${probe.path}：不是公网入口的页面（portal.html）`);
    }
  }
  if (response.headers['x-frame-options'] !== 'DENY') {
    problems.push(`${probe.path}：缺 X-Frame-Options: DENY`);
  }
  if (response.headers['x-content-type-options'] !== 'nosniff') {
    problems.push(`${probe.path}：缺 X-Content-Type-Options: nosniff`);
  }
  return problems;
}

/**
 * 公网入口的一个脚本文件里出现的接口路径只能是三组前缀（主应用的接口清单不能打进公网的产物）
 * @param {string} file 文件名（报告用）
 * @param {string} source 文件内容
 */
export function portalBundleApiProblems(file, source) {
  const found = new Set();
  for (const match of source.matchAll(/["'`](\/api\/[A-Za-z0-9_-]+)/g)) found.add(match[1]);
  const foreign = [...found]
    .filter((p) => !['/api/portal', '/api/factory', '/api/mobile'].includes(p))
    .sort();
  return foreign.length === 0 ? [] : [`${file} 里有内网接口的路径：${foreign.join('、')}`];
}
