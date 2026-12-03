/**
 * @component BuildCodeDetailActions
 * @description 改枪码详情页的复制操作区：展示完整代码，支持复制代码与复制分享链接；
 *              Clipboard API 不可用时由 lib/clipboard 自动回退 execCommand，失败时提示手动选中
 * @author gouxinjie
 * @created 2026-12-03
 */

'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { IconCheck, IconCopy } from '@/components/commons/icons';
import { copyText } from '@/lib/clipboard';

/** 复制目标：改枪码本体 / 当前详情页链接 */
type CopyTarget = 'code' | 'link';

/** 复制反馈：目标 + 是否成功（null 表示待操作） */
interface CopyFeedback {
  /** 本次操作的目标 */
  target: CopyTarget;
  /** 是否复制成功 */
  ok: boolean;
}

/** BuildCodeDetailActions 组件入参 */
interface BuildCodeDetailActionsProps {
  /** 改枪码本体（格式：武器名-场景-编码） */
  code: string;
  /** 详情页绝对地址，用于「复制分享链接」 */
  shareUrl: string;
}

export default function BuildCodeDetailActions({ code, shareUrl }: BuildCodeDetailActionsProps) {
  const [feedback, setFeedback] = useState<CopyFeedback | null>(null);
  /** 标题 id 由 useId 生成：同页出现多个复制区时不会产生重复 id 冲突 */
  const titleId = useId();
  /** 反馈自动复位的定时器，卸载时清理 */
  const timerRef = useRef<number | null>(null);
  /** 组件是否仍挂载：copyText 是异步的，期间用户跳转页面不能对已卸载组件 setState */
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  /**
   * 复制代码或分享链接
   * @param target - 复制目标
   * @returns 无
   */
  const handleCopy = useCallback(
    async (target: CopyTarget): Promise<void> => {
      const ok = await copyText(target === 'code' ? code : shareUrl);
      if (!aliveRef.current) return;
      setFeedback({ target, ok });
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      // 失败提示保留更久，便于用户看清后手动选中
      timerRef.current = window.setTimeout(() => setFeedback(null), ok ? 2200 : 3600);
    },
    [code, shareUrl]
  );

  /** 当前反馈是否命中指定目标 */
  const isCopied = (target: CopyTarget): boolean =>
    feedback?.target === target && feedback.ok;
  /** 当前反馈是否为指定目标失败 */
  const isFailed = (target: CopyTarget): boolean =>
    feedback?.target === target && !feedback.ok;

  return (
    <section
      className="tac-panel tac-panel-plain rounded-lg p-4 sm:p-5"
      aria-labelledby={titleId}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2
          id={titleId}
          className="flex items-center gap-2 text-[13px] font-semibold tracking-wide text-accent"
        >
          <span className="h-3.5 w-[3px] rounded-sm bg-accent" aria-hidden="true" />
          改枪码
        </h2>
        <span className="num text-[10px] tracking-[0.2em] text-muted/50">LOADOUT CODE</span>
      </div>

      <p className="num mt-2 select-all break-all rounded border border-edge bg-bg/60 px-3 py-2.5 text-[12px] leading-relaxed text-main sm:text-[13px]">
        {code}
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => handleCopy('code')}
          className={`inline-flex items-center gap-1.5 rounded-md border px-3.5 py-2 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${
            isCopied('code')
              ? 'border-t2 bg-t2 text-[color:var(--on-accent)]'
              : isFailed('code')
                ? 'border-danger bg-danger text-[color:var(--on-accent)]'
                : 'border-accent bg-accent text-[color:var(--on-accent)] hover:brightness-110'
          }`}
        >
          {isCopied('code') ? (
            <IconCheck className="h-4 w-4 shrink-0" />
          ) : (
            <IconCopy className="h-4 w-4 shrink-0" />
          )}
          {isCopied('code') ? '已复制改枪码' : isFailed('code') ? '请手动选中' : '复制改枪码'}
        </button>

        <button
          type="button"
          onClick={() => handleCopy('link')}
          className={`inline-flex items-center gap-1.5 rounded-md border px-3.5 py-2 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
            isCopied('link')
              ? 'border-t2/60 bg-t2/10 text-t2'
              : isFailed('link')
                ? 'border-danger/60 bg-danger/10 text-danger'
                : 'border-edge bg-panel-hi text-muted hover:border-accent/60 hover:text-accent'
          }`}
        >
          {isCopied('link') ? (
            <IconCheck className="h-4 w-4 shrink-0" />
          ) : (
            <IconCopy className="h-4 w-4 shrink-0" />
          )}
          {isCopied('link') ? '链接已复制' : isFailed('link') ? '复制失败' : '复制分享链接'}
        </button>
      </div>

      <p
        role="status"
        aria-live="polite"
        className={`mt-2 min-h-[1.25rem] text-[11px] ${
          feedback && !feedback.ok ? 'text-danger' : 'text-muted/70'
        }`}
      >
        {feedback
          ? feedback.ok
            ? feedback.target === 'code'
              ? '已复制，进入游戏改装台粘贴即可载入整套配件。'
              : '链接已复制，可分享给队友。'
            : '复制失败，请手动选中上方代码或地址栏链接。'
          : '复制后进入游戏「改装台 → 方案」，粘贴即可载入整套配件。'}
      </p>
    </section>
  );
}
