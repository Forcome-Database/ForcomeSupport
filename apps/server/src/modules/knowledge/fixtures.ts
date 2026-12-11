import type { Intent, KnowledgeDraft } from '@forcome/contracts';
import { readDemoAssetImage } from '@forcome/fixtures/assets';
import { defineFixtureStep, storeContent } from '../core';
import { asset, assetImage, entry, entryVersion, linkWhitelist, type AssetStep } from './schema';

/*
 * 回复辅助的示例数据（合并期待办 12；原型 data.py 的 KB_ASSETS、KB_ASSET_TOPICS、LINK_WHITELIST）：
 * - 素材库图片：逐步的图（packages/fixtures/data/assets）按内容哈希存进附件目录并登记（asset_image），素材的 steps 记哈希、类型、
 *   大小与那一步的文字；全部渠道、全部店铺；
 * - 链接白名单：起步的 5 个域名，全部店铺。
 * 按确定性 id、编号与域名写入，已有的跳过（重复加载不重复；P19 上删掉的起步域名重新加载会回来，同第一期其他示例数据）。
 */
export const knowledgeAssetsFixtureStep = defineFixtureStep({
  name: 'knowledge.assets',
  after: ['channel.stores'],
  async load(tx, fixture, { attachmentDir }) {
    for (const [index, item] of fixture.assets.entries()) {
      const at = new Date(tx.now.getTime() + index);
      const steps: AssetStep[] = [];
      for (const step of item.steps) {
        const content = readDemoAssetImage(step.image);
        const contentHash = await storeContent(attachmentDir, content);
        const image = { contentHash, contentType: 'image/png', size: content.byteLength };
        await tx.db
          .insert(assetImage)
          .values({ ...image, uploadedAt: at, uploadedByName: null })
          .onConflictDoNothing();
        steps.push({ ...image, fileName: step.image, text: step.text });
      }
      await tx.db
        .insert(asset)
        .values({
          id: item.id,
          code: item.code,
          kind: item.kind,
          title: item.title,
          steps,
          url: null,
          topic: item.topic,
          keywords: item.keywords.map((keyword) => keyword.toLowerCase()),
          intents: [],
          platform: null,
          storeIds: [],
          createdAt: at,
          updatedAt: at,
        })
        .onConflictDoNothing();
    }
    for (const [index, entry] of fixture.linkWhitelist.entries()) {
      const storeIds = entry.stores.map((key) => {
        const store = fixture.stores.find((s) => s.key === key);
        if (!store) throw new Error(`白名单示例数据里的店铺不存在：${key}`);
        return store.id;
      });
      await tx.db
        .insert(linkWhitelist)
        .values({
          domain: entry.domain,
          storeIds,
          createdAt: new Date(tx.now.getTime() + index),
          createdByName: null,
        })
        .onConflictDoNothing();
    }
  },
});

/**
 * 知识条目的示例数据（合并期待办 20；原型 data.py 的 KB、KB_BODIES、KB_INTENTS）：9 条有效条目，版本照示例、只存当前这一版。
 * 按确定性 id 写入，已有的跳过。待审核与知识缺口不在这里灌：它们由来信、转人工、每周聚类与坐席的操作产生。
 */
export const knowledgeEntriesFixtureStep = defineFixtureStep({
  name: 'knowledge.entries',
  after: ['org.members', 'channel.stores'],
  async load(tx, fixture) {
    for (const item of fixture.knowledge) {
      const owner = fixture.members.find((m) => m.key === item.owner);
      if (!owner) throw new Error(`知识条目示例数据里的负责人不存在：${item.owner}`);
      const content: KnowledgeDraft = {
        layer: item.layer,
        title: item.title,
        body: item.body,
        storeIds: item.stores.map((key) => {
          const store = fixture.stores.find((s) => s.key === key);
          if (!store) throw new Error(`知识条目示例数据里的店铺不存在：${key}`);
          return store.id;
        }),
        languages: item.languages,
        channels: item.channels,
        intents: item.intents as Intent[],
        ownerId: owner.id,
        validUntil: item.validUntil,
      };
      const at = new Date(item.updatedAt);
      const rows = await tx.db
        .insert(entry)
        .values({
          id: item.id,
          ...content,
          status: 'active',
          source: 'manual',
          createdAt: at,
          updatedAt: at,
          version: item.version,
        })
        .onConflictDoNothing()
        .returning({ id: entry.id });
      if (rows.length === 0) continue;
      await tx.db.insert(entryVersion).values({
        entryId: item.id,
        version: item.version,
        content,
        status: 'active',
        changedAt: at,
        changedByName: owner.name,
      });
    }
  },
});
