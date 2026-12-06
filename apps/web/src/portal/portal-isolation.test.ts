import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/*
 * 公网入口只带它自己的东西（ADR 0003「公网入口是唯一攻击面」、ADR 0007 口径 #8，待办 36）：portal.html 的产物对公网开放，
 * 不能把主应用的接口清单（lib/api.ts 里全部内网接口的路径）、路由与页面打进去。从入口 src/portal/main.tsx 沿 import 走一遍，
 * 核对走到的源码里没有它们。构建后的产物另由 deploy/portal-check.mjs 在 deploy:verify 里核对（只出现公网的三组前缀）。
 */

const SRC = path.resolve(import.meta.dirname, '..');

/** 解析一个 import：@/ 与相对路径解析到 src 下的文件，包名（react、@forcome/contracts 等）不跟进 */
function resolveImport(from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith('@/')) base = path.join(SRC, specifier.slice(2));
  else if (specifier.startsWith('.')) base = path.resolve(path.dirname(from), specifier);
  else return null;
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ]) {
    if (/\.(tsx?|css)$/.test(candidate) && existsSync(candidate)) return candidate;
  }
  throw new Error(`${path.relative(SRC, from)} 引用的 ${specifier} 找不到`);
}

/** 从入口出发走到的全部源码文件（相对 src 的路径） */
function reachableFrom(entry: string): string[] {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (file.endsWith('.css')) continue;
    const { importedFiles } = ts.preProcessFile(readFileSync(file, 'utf8'), true, true);
    for (const { fileName } of importedFiles) {
      const resolved = resolveImport(file, fileName);
      if (resolved) queue.push(resolved);
    }
  }
  return [...seen].map((file) => path.relative(SRC, file).replaceAll('\\', '/')).sort();
}

describe('公网入口不带主应用的接口、路由与页面', () => {
  const files = reachableFrom(path.join(SRC, 'portal', 'main.tsx'));

  it('对照：从主应用的入口走得到 lib/api.ts 与页面（证明这样走得到）', () => {
    const main = reachableFrom(path.join(SRC, 'main.tsx'));
    expect(main).toContain('lib/api.ts');
    expect(main.some((file) => file.startsWith('pages/'))).toBe(true);
  });

  it('走得到门、免登与公网的请求客户端', () => {
    expect(files).toEqual(
      expect.arrayContaining([
        'portal/main.tsx',
        'portal/router.tsx',
        'portal/portal-app.ts',
        'lib/http.ts',
        'lib/dingtalk-inapp.ts',
      ]),
    );
  });

  it('没有主应用的接口清单（lib/api.ts）、路由（router.tsx）、页面（pages/）与会话（lib/session.ts）', () => {
    const forbidden = files.filter(
      (file) =>
        file === 'lib/api.ts' ||
        file === 'router.tsx' ||
        file === 'main.tsx' ||
        file === 'lib/session.ts' ||
        file.startsWith('pages/'),
    );
    expect(forbidden).toEqual([]);
  });

  it('走到的源码里只出现公网的接口前缀（/api/portal/auth、/api/factory、/api/mobile）', () => {
    const paths = new Set<string>();
    for (const file of files) {
      if (file.endsWith('.css')) continue;
      const source = readFileSync(path.join(SRC, file), 'utf8');
      for (const match of source.matchAll(/['"`](\/api\/[a-z_-]+)/g)) paths.add(match[1]!);
    }
    expect(
      [...paths].filter((p) => !['/api/portal', '/api/factory', '/api/mobile'].includes(p)),
    ).toEqual([]);
  });
});
