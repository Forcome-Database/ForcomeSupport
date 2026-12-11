import { z } from 'zod';
import { defineEvent } from '../core';

/**
 * 知识条目生效了一版（规格 3.7）：新建直接生效、审核通过、编辑、续期、重新启用与批量导入时发；停用、过期不发。
 * ai 的订阅（记录知识版本供调用记录的上下文清单）随第 21 张接上
 */
export const knowledgeEntryPublishedEvent = defineEvent(
  'knowledge.entry_published',
  z.object({ entryId: z.uuid(), version: z.int().positive() }),
);
