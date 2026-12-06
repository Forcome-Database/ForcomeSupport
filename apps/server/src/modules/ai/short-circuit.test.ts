import { describe, expect, it } from 'vitest';
import { detectLetterLanguage } from './language';
import {
  isGarbled,
  isThanksOnly,
  shortCircuitOf,
  visibleReply,
  type ShortCircuitLetter,
} from './short-circuit';

function letter(patch: Partial<ShortCircuitLetter>): ShortCircuitLetter {
  return {
    source: 'customer',
    body: 'Hi, my order has not arrived yet. Can you tell me where it is?',
    senderName: 'Oliver Grant',
    attachmentCount: 0,
    otherUnreplied: false,
    ...patch,
  };
}

describe('剥掉引用与签名（email-reply-parser）', () => {
  it('「On … wrote:」与「>」引用、手机签名、「--」签名、Outlook 的原信分隔线都剥掉', () => {
    expect(
      visibleReply(
        'Thanks, got it!\n\nOn Tue, Sep 9, 2026 at 10:00 AM Forcome Direct <support@forcome.com> wrote:\n> Your order shipped.\n> Tracking 1Z999',
      ),
    ).toBe('Thanks, got it!');
    expect(visibleReply('Thanks, got it!\n\nOliver\n\nSent from my iPhone')).toBe(
      'Thanks, got it!\n\nOliver',
    );
    expect(visibleReply('Thanks!\n--\nOliver Grant\nAcme Inc.')).toBe('Thanks!');
    expect(
      visibleReply(
        'Got it, thanks\n\n________________________________\nFrom: Forcome Direct <support@forcome.com>\nSent: Tuesday, September 9, 2026 10:00 AM\nTo: Oliver\nSubject: Re: Order\n\nYour order shipped',
      ),
    ).toBe('Got it, thanks');
  });

  it('西班牙语的「El … escribió:」引用也剥掉', () => {
    expect(
      visibleReply(
        'Muchas gracias, recibido.\n\nEl mar, 9 sept 2026 a las 10:00, Forcome <soporte@forcome.mx> escribió:\n> Su pedido fue enviado.',
      ),
    ).toBe('Muchas gracias, recibido.');
  });
});

describe('致谢与确认（AC-TK-31：去掉引用与签名后不超过 15 个词、全由致谢确认词组成、没有问号与附件）', () => {
  it('「Thanks, got it!」与西班牙语的「Muchas gracias, recibido.」是致谢', () => {
    expect(isThanksOnly('Thanks, got it!', '')).toBe(true);
    expect(isThanksOnly('Muchas gracias, recibido.', '')).toBe(true);
    expect(isThanksOnly('Perfect, thank you so much for the quick reply 🙏', '')).toBe(true);
    expect(isThanksOnly('Ya llegó, ¡mil gracias!', '')).toBe(true);
  });

  it('末尾署名是发件人自己的名字不算词', () => {
    expect(isThanksOnly('Thanks, got it!\n\nOliver', 'Oliver Grant')).toBe(true);
    expect(isThanksOnly('Thanks, got it!\n\nBest regards,\nOliver Grant', 'Oliver Grant')).toBe(
      true,
    );
  });

  it('夹着别的词、带问号、超过 15 个词的都不是', () => {
    expect(isThanksOnly('Thanks, but I received the wrong color.', '')).toBe(false);
    expect(isThanksOnly('Thanks! When will it ship?', '')).toBe(false);
    expect(isThanksOnly('Gracias ¿y la factura', '')).toBe(false);
    expect(isThanksOnly('Not received, thanks', '')).toBe(false);
    expect(
      isThanksOnly(
        'Thank you thank you thank you thank you thank you thank you thank you thank you',
        '',
      ),
    ).toBe(false);
    expect(isThanksOnly('', '')).toBe(false);
  });
});

describe('乱码', () => {
  it('替换字符、编码错位（mojibake）、没解开的 base64 大段算乱码', () => {
    expect(isGarbled('��� ���� ��� ������ ���� ����')).toBe(true);
    expect(isGarbled('Hola, Â¿dÃ³nde estÃ¡ mi pedido? Ya pasÃ³ una semana')).toBe(true);
    expect(
      isGarbled(
        'SGVsbG8sIG15IG9yZGVyIGhhcyBub3QgYXJyaXZlZCB5ZXQuIENhbiB5b3UgdGVsbCBtZSB3aGVyZSBpdCBpcz8gVGhhbmtz',
      ),
    ).toBe(true);
  });

  it('正常的英语、西班牙语、带订单号与表情的来信不算', () => {
    expect(isGarbled('Hi, my order 113-4455667-8899001 has not arrived yet 😟')).toBe(false);
    expect(isGarbled('¿Dónde está mi pedido? Ya pasó una semana.')).toBe(false);
    expect(isGarbled('ok')).toBe(false);
  });
});

describe('语言检测（eld，R-LG-02：只在把握高时下结论）', () => {
  it('英语、西班牙语、法语的正常来信把握高', () => {
    expect(
      detectLetterLanguage('Hi, my order has not arrived yet. Can you tell me where it is?'),
    ).toEqual({
      language: 'en',
      confident: true,
    });
    expect(detectLetterLanguage('Hola, mi pedido todavía no ha llegado. ¿Dónde está?')).toEqual({
      language: 'es',
      confident: true,
    });
    expect(
      detectLetterLanguage(
        "Bonjour, ma commande n'est toujours pas arrivée. Pouvez-vous me dire où elle est ?",
      ),
    ).toEqual({ language: 'fr', confident: true });
  });

  it('太短（不到 12 个字母）或几种语言分不开的，不下结论', () => {
    expect(detectLetterLanguage('Merci !').confident).toBe(false);
    expect(detectLetterLanguage('Grazie, perfect!').confident).toBe(false);
    expect(detectLetterLanguage('Hola, el tracking no funciona').confident).toBe(false);
    expect(detectLetterLanguage('113-4455667 !!!')).toEqual({ language: null, confident: false });
  });
});

describe('短路（规格 4.1 ①）', () => {
  it('生产厂与其他供应商的来信 → 转人工，原因写来源', () => {
    expect(shortCircuitOf(letter({ source: 'producer' }))).toEqual({
      kind: 'supplier',
      reason: 'producer',
    });
    expect(shortCircuitOf(letter({ source: 'other_supplier' }))).toEqual({
      kind: 'supplier',
      reason: 'other_supplier',
    });
  });

  it('致谢与确认 → 标记无需回复；有附件、或工单里还有别的未回复来信时交给后面的步骤', () => {
    expect(shortCircuitOf(letter({ body: 'Thanks, got it!' }))).toEqual({ kind: 'thanks' });
    expect(shortCircuitOf(letter({ body: 'Thanks, got it!', attachmentCount: 1 }))).toBeNull();
    expect(shortCircuitOf(letter({ body: 'Thanks, got it!', otherUnreplied: true }))).toBeNull();
  });

  it('只有附件没有正文 → 无法处理的内容', () => {
    expect(
      shortCircuitOf(
        letter({
          body: '\n\nOn Tue, Sep 9, 2026 Forcome wrote:\n> Could you send a photo?',
          attachmentCount: 2,
        }),
      ),
    ).toEqual({ kind: 'unprocessable', detail: 'attachments_only', language: null, excerpt: '' });
  });

  it('正文乱码 → 无法处理的内容，片段取正文开头', () => {
    const result = shortCircuitOf(letter({ body: '��� ���� ��� ������ ���� ����' }));
    expect(result).toMatchObject({ kind: 'unprocessable', detail: 'garbled', language: null });
  });

  it('英西以外且把握高（AC-AI-42 法语）→ 无法处理的内容；把握低的交给分诊', () => {
    expect(
      shortCircuitOf(
        letter({
          body: "Bonjour, ma commande n'est toujours pas arrivée. Pouvez-vous me dire où elle est ?",
        }),
      ),
    ).toMatchObject({ kind: 'unprocessable', detail: 'unsupported_language', language: 'fr' });
    expect(shortCircuitOf(letter({ body: 'Merci !' }))).toBeNull();
  });

  it('普通的英语、西班牙语来信不短路', () => {
    expect(shortCircuitOf(letter({}))).toBeNull();
    expect(
      shortCircuitOf(letter({ body: 'Hola, mi pedido todavía no ha llegado. ¿Dónde está?' })),
    ).toBeNull();
  });
});
