import { describe, expect, it } from 'vitest';
import { isChineseLanguage, needsTranslation } from './language';

describe('要不要翻译（R-LG-01：中文来信不翻译）', () => {
  it('中文来信（夹着型号与订单号）不翻译', () => {
    expect(
      needsTranslation('你好，我上周买的 V8 吸尘器充不进电，订单号 113-4455667，麻烦看一下。'),
    ).toBe(false);
  });

  it('日文来信有汉字也有假名：要翻译', () => {
    expect(needsTranslation('注文した掃除機が届きません。確認をお願いします。')).toBe(true);
  });

  it('韩文来信：要翻译', () => {
    expect(needsTranslation('주문한 청소기가 아직 도착하지 않았습니다. 확인 부탁드립니다.')).toBe(
      true,
    );
  });

  it('英文、西班牙文要翻译；没有文字的不翻译', () => {
    expect(needsTranslation('Where is my order? It has been two weeks.')).toBe(true);
    expect(needsTranslation('¿Dónde está mi pedido?')).toBe(true);
    expect(needsTranslation('  113-4455667 !!! ')).toBe(false);
  });

  it('只有个别汉字的外文（汉字占比不到一半）照样翻译', () => {
    expect(needsTranslation('Hello, my name is 李 and my order has not arrived yet.')).toBe(true);
  });

  it('模型判出的原文语言：zh 及其地区写法算中文', () => {
    expect(['zh', 'ZH', 'zh-CN', 'zh_Hant'].map(isChineseLanguage)).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(['en', 'es', 'ja', 'zu'].map(isChineseLanguage)).toEqual([false, false, false, false]);
  });
});
