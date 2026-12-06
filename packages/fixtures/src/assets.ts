// 素材库示例图片（合并期待办 12）：demo.json 的 assets[].image 指的文件，在 data/assets/ 下（由 scripts/fixtures/draw_asset_images.py 画）。
// 只在 Node 里用（示例数据加载步骤读它、按内容哈希存进附件目录），所以与 index.ts 分开导出，前端引夹具不带上 node:fs；
// node 的类型也只在这个文件引（用仓库根的 @types/node），index.ts 照旧不带，保证前端能用。
/// <reference types="node" />
import { readFileSync } from 'node:fs';

/** 读一张示例图片（文件名取 assets[].image） */
export function readDemoAssetImage(image: string): Uint8Array {
  if (!/^[A-Za-z0-9-]+\.png$/.test(image)) throw new Error(`示例图片的文件名不对：${image}`);
  return new Uint8Array(readFileSync(new URL(`../data/assets/${image}`, import.meta.url)));
}
