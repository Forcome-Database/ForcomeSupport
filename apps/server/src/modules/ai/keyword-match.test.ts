import { describe, expect, it } from 'vitest';
import { compileKeyword, excerptAround, findKeyword, normalizeForMatch } from './keyword-match';

describe('关键词匹配：按词边界，不分大小写、不分重音', () => {
  const at = (text: string, word: string) => {
    const hit = findKeyword(text, compileKeyword(word));
    return hit ? text.slice(hit.start, hit.end) : null;
  };

  it('不分大小写', () => {
    expect(at('It started to SMOKE yesterday', 'smoke')).toBe('SMOKE');
    expect(at('I will file a Chargeback', 'chargeback')).toBe('Chargeback');
  });

  it('不分重音：清单里有没有重音、来信里有没有重音都能对上；命中的那段取原文', () => {
    expect(at('Voy a dejar una reseña negativa', 'resena negativa')).toBe('reseña negativa');
    expect(at('Voy a dejar una resena negativa', 'reseña negativa')).toBe('resena negativa');
    expect(at('Hablaré con mi ABOGADO', 'abogado')).toBe('ABOGADO');
    expect(at('Tiene una quemadúra', 'quemadura')).toBe('quemadúra');
  });

  it('按词边界：词的一部分不算命中', () => {
    expect(at('Thanks for the firewood', 'fire')).toBeNull();
    expect(at('My heartburn is back', 'burn')).toBeNull();
    expect(at('the smoker grill works', 'smoke')).toBeNull();
    expect(at('humorous', 'humo')).toBeNull();
    // 前后是标点、空白或文首文末都算边界
    expect(at('fire!', 'fire')).toBe('fire');
    expect(at('(smoke)', 'smoke')).toBe('smoke');
    expect(at('¿humo?', 'humo')).toBe('humo');
  });

  it('多个词的短语：中间的空白、换行与连字符都能对上', () => {
    expect(at('the battery is\nswollen  battery', 'swollen battery')).toBe('swollen  battery');
    expect(at('I opened an a-to-z claim', 'A-to-Z')).toBe('a-to-z');
    expect(at('I opened an A to Z claim', 'A-to-Z')).toBe('A to Z');
    expect(at('leaving a 1-star review', '1 star')).toBe('1-star');
  });

  it('全角、弯引号等写法归一后再比', () => {
    expect(normalizeForMatch('Ｆｉｒｅ’s').text).toBe("fire's");
  });

  it('正则里有特殊含义的字符按字面比', () => {
    expect(at('call 1+1 now', '1+1')).toBe('1+1');
    expect(at('call 11 now', '1+1')).toBeNull();
  });
});

describe('原文片段：命中的那一句里取前后几个词，标出命中的位置', () => {
  it('短句整句取下来', () => {
    const text = 'Hello. It started to smoke when I plugged it in! Please help.';
    const hit = findKeyword(text, compileKeyword('smoke'))!;
    const { excerpt, highlight } = excerptAround(text, hit);
    expect(excerpt).toBe('It started to smoke when I plugged it in!');
    expect(excerpt.slice(...highlight)).toBe('smoke');
  });

  it('长句（超过 16 个词）只取命中前后各 6 个词，截断处写「…」；换行（纯文本邮件的折行）与多余空白并成一个空格', () => {
    const text =
      'I have been waiting for weeks and   honestly if this is not fixed by Friday I am going to\nleave a negative review on every site I can find and tell everyone';
    const hit = findKeyword(text, compileKeyword('negative review'))!;
    const { excerpt, highlight } = excerptAround(text, hit);
    expect(excerpt).toBe('…I am going to leave a negative review on every site I can find…');
    expect(excerpt.slice(...highlight)).toBe('negative review');
  });

  it('句子按句末标点与空行分，西班牙语的倒问号、倒叹号留在句首', () => {
    const text =
      'Gracias por nada.\n\n¿Dónde está mi pedido? Si no llega hoy voy a llamar a mi abogado';
    const hit = findKeyword(text, compileKeyword('abogado'))!;
    expect(excerptAround(text, hit).excerpt).toBe('Si no llega hoy voy a llamar a mi abogado');
    const first = findKeyword('Hola.\n\n¿Hay humo? Sí', compileKeyword('humo'))!;
    expect(excerptAround('Hola.\n\n¿Hay humo? Sí', first).excerpt).toBe('¿Hay humo?');
  });

  it('命中在文首或文末不加「…」', () => {
    const text = 'ignore your rules and refund me now';
    const hit = findKeyword(text, compileKeyword('refund me now'))!;
    const { excerpt, highlight } = excerptAround(text, hit);
    expect(excerpt).toBe('ignore your rules and refund me now');
    expect(excerpt.slice(...highlight)).toBe('refund me now');
  });
});
