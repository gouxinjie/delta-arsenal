/**
 * @component PickerTrigger
 * @description 自绘表单触发器：外观与表单输入框一致（同边框 / 同内距 / 同字号），
 *              右侧带展开箭头，用于点开弹窗或下拉面板，替代原生 select 以保持站点主题一致。
 *              筛选栏、改枪码录入器、FilterDropdown 共用这一份尺寸与状态样式，
 *              避免同一套触发器在三个文件里各写一遍、字号与高度逐渐走样。
 * @author gouxinjie
 * @created 2026-12-02
 * @updated 2026-12-02
 */
'use client';

import type { Ref } from 'react';

/** PickerTrigger 组件入参 */
interface PickerTriggerProps {
  /** 无障碍标签（aria-label），应自带当前值，如「按枪械筛选，当前 AK-12突击步枪」 */
  label: string;
  /** 展示文案：已选值，或未选时的占位文案 */
  text: string;
  /**
   * 是否处于未选择态
   * @description 为 true 时文案用弱化色，观感与输入框 placeholder 一致
   * @default false
   */
  isPlaceholder?: boolean;
  /** 点击展开回调 */
  onClick: () => void;
  /** 浮层是否展开：输出 aria-expanded，并翻转箭头 */
  expanded: boolean;
  /**
   * 弹出层类型，决定 aria-haspopup
   * @default 'dialog'
   */
  hasPopup?: 'dialog' | 'listbox';
  /** 浮层元素 id，传入时输出 aria-controls（仅在展开时由调用方提供） */
  controls?: string;
  /**
   * 控件尺寸
   * @description sm 为筛选栏紧凑款（12/13px）；md 与录入表单输入框等高（14px，
   *              窄屏由 globals.css 的 .form-control 统一抬到 16px 防止 iOS 聚焦放大）
   * @default 'sm'
   */
  size?: 'sm' | 'md';
  /** 触发器节点引用（FilterDropdown 需要用它测量位置与归还焦点） */
  ref?: Ref<HTMLButtonElement>;
}

/** 尺寸对应的内距与字号：sm 跟随筛选栏，md 与录入器 INPUT_CLASS 保持同高 */
const SIZE_CLASS: Record<'sm' | 'md', string> = {
  sm: 'py-2 pl-3 pr-2.5 text-[12px] sm:text-[13px]',
  md: 'form-control px-3 py-1.5 text-[14px]',
};

export default function PickerTrigger({
  label,
  text,
  isPlaceholder = false,
  onClick,
  expanded,
  hasPopup = 'dialog',
  controls,
  size = 'sm',
  ref,
}: PickerTriggerProps) {
  return (
    <button
      ref={ref}
      type="button"
      onClick={onClick}
      onKeyDown={(event) => {
        // 方向键等同点击：键盘用户不必先 Tab 到箭头再按回车；
        // 已展开时交给浮层内的选项导航，不再回调（否则会把浮层收起）
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        if (!expanded) onClick();
      }}
      aria-label={label}
      aria-haspopup={hasPopup}
      aria-expanded={expanded}
      aria-controls={controls}
      className={`num flex w-full items-center justify-between gap-2 rounded border border-edge bg-bg outline-none transition-colors hover:border-accent/50 focus-visible:border-accent ${SIZE_CLASS[size]}`}
    >
      <span className={`min-w-0 truncate ${isPlaceholder ? 'text-muted' : 'text-main'}`}>
        {text}
      </span>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        className={`h-4 w-4 shrink-0 text-muted transition-transform ${expanded ? 'rotate-180' : ''}`}
        aria-hidden="true"
      >
        <path d="m6 9 6 6 6-6" />
      </svg>
    </button>
  );
}
