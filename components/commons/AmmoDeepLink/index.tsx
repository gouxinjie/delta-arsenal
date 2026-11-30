/**
 * @component AmmoDeepLink
 * @description 弹药库深链定位（?ammo=<id> 精确命中 / ?q=<关键词> 旧链接模糊兜底）：
 *              滚动到目标条目并短暂高亮，目标被筛选条件挡住时先广播复位筛选再重试一次。
 *              独立成「渲染 null」的极小组件是有意为之：useSearchParams 会让所在 Suspense
 *              边界在静态预渲染时降级为 fallback，若包住整个 AmmoBrowser，118 条弹药就会
 *              缺席首屏 HTML；本组件只做定位，高亮通过 DOM 类（.ammo-flash，见 globals.css）
 *              直接添加/移除，列表本体保持完整 SSG 输出。
 * @author gouxinjie
 * @created 2026-11-30
 * @updated 2026-11-30
 */
'use client';

import { useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import type { AmmoView } from '@/types/ammo';

/** 高亮类名（样式定义在 app/globals.css 的 .ammo-flash） */
const FLASH_CLASS = 'ammo-flash';

/** 高亮持续时长（ms），到期自动淡出，避免强调色长期占用注意力 */
const FLASH_MS = 2400;

/** 首次定位前的延迟：等路由切换的「回到顶部」与首帧布局落定，否则滚动位置会被覆盖 */
const LOCATE_DELAY_MS = 60;

/** 筛选复位后的重试延迟：给 React 状态更新留一拍时间 */
const RETRY_DELAY_MS = 250;

/**
 * 在当前视口的 DOM 里查找深链目标的可见条目（移动端列表 / 桌面表格两套 DOM 共用同一标记，
 * 仅渲染中的那套 offsetParent 非空）
 * @param focusId - 弹药 id
 * @returns 可见的目标元素；被筛选或视口拆分隐藏时为 null
 */
function findVisibleTarget(focusId: string): HTMLElement | null {
  return (
    Array.from(document.querySelectorAll<HTMLElement>(`[data-ammo-id="${focusId}"]`)).find(
      (el) => el.offsetParent !== null
    ) ?? null
  );
}

/**
 * 滚动定位并短暂高亮目标条目
 * @param target - 可见的目标元素
 */
function locateAndFlash(target: HTMLElement): void {
  // 直接定位，不做平滑滚动过渡（深链是「跳转」语义，动画反而拖慢落点）
  target.scrollIntoView({ block: 'center', behavior: 'auto' });
  target.classList.add(FLASH_CLASS);
  window.setTimeout(() => target.classList.remove(FLASH_CLASS), FLASH_MS);
}

/** AmmoDeepLink 入参 */
interface AmmoDeepLinkProps {
  /** 全量弹药列表：用于把 ?q= 关键词解析为具体弹药 id */
  ammo: AmmoView[];
}

export default function AmmoDeepLink({ ammo }: AmmoDeepLinkProps) {
  const sp = useSearchParams();
  const ammoParam = sp.get('ammo') ?? '';
  const queryParam = sp.get('q') ?? '';

  /** 已完成定位的目标 id：同一目标只定位一次，避免用户改筛选时被反复拉回 */
  const locatedIdRef = useRef<string | null>(null);

  useEffect(() => {
    // 深链目标：?ammo= 按 id 精确命中（按名称模糊检索会在 M855 / M855A1 这类同前缀
    // 弹种上选错），否则 ?q= 按名称模糊命中；两者都无效时不定位
    const focusId = ammoParam
      ? ammo.some((a) => a.id === ammoParam)
        ? ammoParam
        : null
      : queryParam
        ? (ammo.find((a) => a.name.toLowerCase().includes(queryParam.toLowerCase()))?.id ?? null)
        : null;
    if (!focusId || locatedIdRef.current === focusId) return;

    let retryTimer: number | null = null;
    const timer = window.setTimeout(() => {
      const target = findVisibleTarget(focusId);
      if (!target) {
        // 目标被当前筛选条件挡住：广播复位请求给 AmmoBrowser（window 事件解耦，
        // 避免为传 setState 把列表拖进 CSR 降级），稍后重试一次；仍找不到就放弃，
        // 不再循环拉扯用户
        window.dispatchEvent(new CustomEvent('ammo:reset-filters'));
        retryTimer = window.setTimeout(() => {
          locatedIdRef.current = focusId;
          const retryTarget = findVisibleTarget(focusId);
          if (retryTarget) locateAndFlash(retryTarget);
        }, RETRY_DELAY_MS);
        return;
      }
      locatedIdRef.current = focusId;
      locateAndFlash(target);
    }, LOCATE_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      if (retryTimer !== null) window.clearTimeout(retryTimer);
    };
  }, [ammo, ammoParam, queryParam]);

  return null;
}
