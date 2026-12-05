/** 包含匹配（ILIKE）的模式：前后加 %，搜索词里的 % _ \ 按字面匹配（P27 对象编号搜索、顶栏全局搜索共用） */
export function containsPattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}
