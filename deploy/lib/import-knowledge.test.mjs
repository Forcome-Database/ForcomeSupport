import { describe, expect, it } from 'vitest';
import { importKnowledgeRun } from './import-knowledge.mjs';

const resolve = (file) => `/repo/${file}`;

describe('知识条目批量导入子命令的参数', () => {
  it('表格挂成容器里 /import/ 下的只读文件，沿用原名；试运行加 --dry-run', () => {
    expect(importKnowledgeRun(['in/知识表.xlsx', '--dry-run'], resolve)).toEqual({
      volumes: ['/repo/in/知识表.xlsx:/import/知识表.xlsx:ro'],
      command: ['node', 'dist/import-knowledge.mjs', '/import/知识表.xlsx', '--dry-run'],
    });
    expect(importKnowledgeRun(['知识表.csv'], resolve)).toEqual({
      volumes: ['/repo/知识表.csv:/import/知识表.csv:ro'],
      command: ['node', 'dist/import-knowledge.mjs', '/import/知识表.csv'],
    });
  });

  it('没给表格、给了两个表格或不认识的参数时报用法', () => {
    expect(importKnowledgeRun([], resolve)).toHaveProperty('error');
    expect(importKnowledgeRun(['a.xlsx', 'b.xlsx'], resolve)).toHaveProperty('error');
    expect(importKnowledgeRun(['a.xlsx', '--mapping', 'm.json'], resolve)).toHaveProperty('error');
  });
});
