import {
  REPLY_TRANSLATE_IDLE_MS,
  type ReplyLanguage,
  type ReplyTranslation,
} from '@forcome/contracts';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { api } from '@/lib/api';
import {
  failedFor,
  freshTranslation,
  translationStatus,
  type TranslationFailure,
  type TranslationRecord,
  type TranslationStatus,
} from './reply-assist-state';

/*
 * 用中文写的译文与回译（PRD R-LG-03、AC-AI-09；协调者 2026-12-06 定）：中文稿停下输入约 1.5 秒或输入框失焦时调一次
 * POST /api/ai/tickets/{number}/reply-translation；再输入、改回复语言、关掉开关时用 AbortSignal 取消还在路上的那次。
 * 没生成出来的就地写「AI 暂时没有生成出来」带「重试」，同一份中文稿不自动再试。ensure() 给「发送」用：译文过期时立刻生成
 * （同一份稿已在生成时不重复发）。
 */

interface InFlight {
  readonly controller: AbortController;
  readonly source: string;
  readonly language: ReplyLanguage;
}

export interface ReplyTranslationState {
  readonly status: TranslationStatus;
  /** 对得上的译文，或过期时上一份（右栏淡显） */
  readonly translation: ReplyTranslation | null;
  /** 对得上当前中文稿与语言的译文（发送用） */
  readonly fresh: ReplyTranslation | null;
  /** 译文过期时立刻生成（失焦、点「发送」） */
  readonly ensure: () => void;
  /** 发出后清空 */
  readonly reset: () => void;
}

export function useReplyTranslation({
  number,
  enabled,
  chinese,
  language,
  onError,
}: {
  number: string;
  enabled: boolean;
  chinese: string;
  language: ReplyLanguage;
  /** 生成被拒（别人持锁、工单已关闭等）时交给回复框处理；返回后照样记为没生成出来 */
  onError: (error: unknown) => void;
}): ReplyTranslationState {
  const [last, setLast] = useState<TranslationRecord | null>(null);
  const [failure, setFailure] = useState<TranslationFailure | null>(null);
  const inFlight = useRef<InFlight | null>(null);
  const source = chinese.trim();

  const abort = () => {
    inFlight.current?.controller.abort();
    inFlight.current = null;
  };

  const generate = (text: string, lang: ReplyLanguage) => {
    const current = inFlight.current;
    if (current && current.source === text && current.language === lang) return;
    abort();
    const controller = new AbortController();
    void (async () => {
      try {
        const result = await api.translateReply(
          number,
          { chinese: text, language: lang },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setLast({ result, source: text });
        setFailure(null);
      } catch (error) {
        if (controller.signal.aborted) return;
        onError(error);
        setFailure({ source: text, language: lang });
      } finally {
        if (inFlight.current?.controller === controller) inFlight.current = null;
      }
    })();
    inFlight.current = { controller, source: text, language: lang };
  };

  /** 中文稿或语言变了：取消路上那次，停输 1.5 秒后生成（对得上的、刚失败过的不生成） */
  const schedule = useEffectEvent((text: string, lang: ReplyLanguage) => {
    const current = inFlight.current;
    if (current && (current.source !== text || current.language !== lang)) abort();
    if (!enabled || !text) {
      abort();
      return null;
    }
    if (freshTranslation(last, text, lang) || failedFor(failure, text, lang)) return null;
    if (inFlight.current) return null;
    return setTimeout(() => generate(text, lang), REPLY_TRANSLATE_IDLE_MS);
  });

  useEffect(() => {
    const timer = schedule(source, language);
    return () => {
      if (timer !== null) clearTimeout(timer);
    };
  }, [enabled, source, language]);

  // 卸载时取消路上那次
  useEffect(() => () => inFlight.current?.controller.abort(), []);

  const status = translationStatus({ chinese, language, last, failure });
  const fresh = freshTranslation(last, chinese, language);
  return {
    status,
    translation: fresh ?? last?.result ?? null,
    fresh,
    ensure: () => {
      if (!enabled || !source || fresh) return;
      generate(source, language);
    },
    reset: () => {
      abort();
      setLast(null);
      setFailure(null);
    },
  };
}
