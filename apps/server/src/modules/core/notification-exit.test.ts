import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as core from './index';

/*
 * 钉钉工作通知只有一个出口（合并期规格 2.6，待办 05）：业务模块经 org 的 notifyByRule 选人，调 core 的 sendNotification 投递；
 * 排入待发（queueWorkNotifications）只在 sendNotification 里，真正调钉钉发送（sendWorkNotification）只在每分钟的发送任务里。
 * 按源码扫一遍，谁绕过去直接排入或直接调钉钉发送都会失败（模块边界的 lint 另挡住引用 core 的内部文件）。
 */

const SRC = fileURLToPath(new URL('../../', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** 源码里写了这段的文件（相对 src，斜杠统一） */
function filesContaining(pattern: RegExp): string[] {
  return sources(SRC)
    .filter((path) => pattern.test(readFileSync(path, 'utf8')))
    .map((path) => relative(SRC, path).replaceAll('\\', '/'))
    .sort();
}

describe('钉钉工作通知只经 core 的 sendNotification（合并期规格 2.6）', () => {
  it('core 不导出排入函数', () => {
    expect(Object.keys(core)).not.toContain('queueWorkNotifications');
    expect(Object.keys(core)).toContain('sendNotification');
  });

  it('排入待发只在 sendNotification 里；写待发表只在排入函数里', () => {
    expect(filesContaining(/queueWorkNotifications\(/)).toEqual([
      'modules/core/notifications.ts',
      'modules/core/work-notifications.ts',
    ]);
    expect(filesContaining(/insert\(workNotification\)/)).toEqual([
      'modules/core/work-notifications.ts',
    ]);
  });

  it('调钉钉发工作通知只在每分钟的发送任务里（钉钉客户端实现它）', () => {
    expect(filesContaining(/\.sendWorkNotification\(/)).toEqual([
      'modules/core/work-notifications.ts',
    ]);
  });

  it('业务模块不直接调 sendNotification：选人在 org 的 notifyByRule', () => {
    expect(filesContaining(/\bsendNotification\(/)).toEqual([
      'modules/core/notifications.ts',
      'modules/org/notifications.ts',
    ]);
  });
});
