/**
 * @component FilterDropdown
 * @description 通用单选下拉：触发器为描边控件，展开后是主题化选项面板（选中项强调色实底），
 *              点击选项即时生效；点击外部 / Esc / Tab 收起并归还焦点。
 *              面板通过 Portal 挂到 body 并用 fixed 定位（下方空间不足时向上翻），
 *              因此可以放进滚动容器（如录入抽屉）而不被裁切；替代原生 select，
 *              避免系统弹层与站点深色 / 浅色主题割裂。
 * @author gouxinjie
 * @created 2026-12-02
 * @updated 2026-12-02
 */
'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import PickerTrigger from '@/components/commons/PickerTrigger';

/** FilterDropdown 组件入参 */
interface FilterDropdownProps {
  /** 无障碍标签，同时作为选项列表的 aria-label */
  label: string;
  /** 当前选中值 */
  value: string;
  /** 选项列表，value / label 成对，数组顺序即展示顺序 */
  options: readonly { value: string; label: string }[];
  /**
   * 选中回调
   * @param value - 被点击选项的 value（点击选项立即触发）
   */
  onChange: (value: string) => void;
  /**
   * 未选中时的占位文案（表单场景用）
   * @default 不传时回退为 label
   */
  placeholder?: string;
  /**
   * 控件尺寸
   * @description sm 为筛选栏紧凑款（12/13px），md 为录入表单款（14px，窄屏随输入框抬到 16px）
   * @default 'sm'
   */
  size?: 'sm' | 'md';
}

/** 浮层定位信息（fixed 坐标；top / bottom 二选一，由可用空间决定朝下还是朝上展开） */
interface MenuPosition {
  /** 距视口左边的距离 */
  left: number;
  /** 面板宽度，与触发器一致 */
  width: number;
  /** 向下展开时的上边距 */
  top?: number;
  /** 向上展开时的下边距 */
  bottom?: number;
  /** 面板最大高度，超出后内部滚动 */
  maxHeight: number;
}

export default function FilterDropdown({
  label,
  value,
  options,
  onChange,
  placeholder,
  size = 'sm',
}: FilterDropdownProps) {
  /** 面板是否展开 */
  const [open, setOpen] = useState(false);
  /** 展开时的浮层坐标，关闭后保留上一次值（不影响渲染） */
  const [position, setPosition] = useState<MenuPosition | null>(null);
  /** 触发器 + 面板的根节点，用于判断点击是否落在组件内部 */
  const rootRef = useRef<HTMLDivElement>(null);
  /** 触发器，关闭后把焦点还回去 */
  const triggerRef = useRef<HTMLButtonElement>(null);
  /** Portal 面板节点（同一次点击会落在 root 之外，需要单独判断） */
  const menuRef = useRef<HTMLDivElement>(null);
  /** 各选项节点，键盘上下键移动焦点用 */
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const menuId = useId();

  /** 当前选中项；表单未选时为 undefined */
  const selected = options.find((option) => option.value === value);
  /** 触发器文案：选中项 > 占位文案 > 标签 */
  const displayText = selected?.label ?? placeholder ?? label;
  /** 未选中且配置了占位文案时用弱化色，和输入框 placeholder 观感一致 */
  const showPlaceholder = !selected && placeholder !== undefined;

  /**
   * 收起面板
   * @param focusTrigger - 是否把焦点交还触发器（Esc / 选中 / Tab 后需要，点击外部不需要）
   */
  const close = useCallback((focusTrigger = false) => {
    setOpen(false);
    if (focusTrigger) triggerRef.current?.focus();
  }, []);

  /**
   * 按触发器当前视口位置计算浮层坐标
   * @description 下方至少能放下 200px 就向下展开，否则比较上下空间后向上翻；
   *              宽度跟随触发器，左右各留 8px 防止贴边；
   *              触发器完全滚出视口时返回 null（调用方收起面板）
   * @returns 浮层定位信息；触发器不在视口内时返回 null
   */
  const measurePosition = useCallback((): MenuPosition | null => {
    const trigger = triggerRef.current;
    if (!trigger) return null;
    const rect = trigger.getBoundingClientRect();
    if (rect.bottom <= 0 || rect.top >= window.innerHeight) return null;
    const gutter = 8;
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const spaceBelow = viewportH - rect.bottom - gutter;
    const spaceAbove = rect.top - gutter;
    const maxMenuHeight = 320;
    const below = spaceBelow >= Math.min(maxMenuHeight, 200) || spaceBelow >= spaceAbove;
    const width = Math.min(rect.width, viewportW - gutter * 2);
    // 向上翻时底边贴着触发器上沿，面板高度必须按上方可用空间裁剪：
    // 否则留 140px 下限会让面板顶出视口，前几个选项既看不到也点不到
    const available = below ? spaceBelow : spaceAbove;
    return {
      left: Math.max(gutter, Math.min(rect.left, viewportW - width - gutter)),
      width,
      maxHeight: Math.max(0, Math.min(maxMenuHeight, available)),
      ...(below ? { top: rect.bottom + 4 } : { bottom: viewportH - rect.top + 4 }),
    };
  }, []);

  /** 展开面板：先量位置，触发器不可见（如抽屉已滚走）时不展开 */
  const openMenu = (): void => {
    const next = measurePosition();
    if (!next) return;
    setPosition(next);
    setOpen(true);
  };

  // 展开时把焦点放到当前选中项：键盘用户打开后可直接上下切换
  useEffect(() => {
    if (!open) return;
    const index = Math.max(
      0,
      options.findIndex((option) => option.value === value)
    );
    optionRefs.current[index]?.focus();
  }, [open, options, value]);

  // 点击面板外部收起；Esc 收起（捕获阶段先于抽屉的 Esc 关闭）；
  // 页面 / 容器滚动与窗口缩放时跟随触发器重新定位，触发器滚出视口才收起
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      // 捕获阶段拦截：录入抽屉自己也监听 Esc，先收下拉，再按一次才关抽屉
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    const onViewportChange = (event: Event): void => {
      // 面板内部列表滚动不算：浮层位置不依赖它
      if (menuRef.current?.contains(event.target as Node)) return;
      const next = measurePosition();
      if (!next) {
        setOpen(false);
        return;
      }
      // 位置没变时不触发重渲染，避免滚动时反复重排长列表
      setPosition((prev) =>
        prev &&
        prev.left === next.left &&
        prev.width === next.width &&
        prev.top === next.top &&
        prev.bottom === next.bottom &&
        prev.maxHeight === next.maxHeight
          ? prev
          : next
      );
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('scroll', onViewportChange, true);
    window.addEventListener('resize', onViewportChange);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);
    };
  }, [open, close, measurePosition]);

  /**
   * 移动焦点到指定下标
   * @param index - 目标选项下标，调用方保证在范围内
   */
  const focusOption = (index: number): void => {
    optionRefs.current[index]?.focus();
  };

  /** 面板键盘：↑↓ 循环切换、Home/End 首尾、Tab 收起并把焦点还给触发器 */
  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (!options.length) return;
    const current = optionRefs.current.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusOption(current < 0 ? 0 : (current + 1) % options.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      focusOption(current < 0 ? 0 : (current - 1 + options.length) % options.length);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusOption(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusOption(options.length - 1);
    } else if (event.key === 'Tab') {
      // 选项是程序化焦点（tabIndex=-1），先收回触发器再让下一次 Tab 正常离开
      event.preventDefault();
      close(true);
    }
  };

  /** 选项尺寸随控件尺寸走，md 下用 14px 与表单正文一致 */
  const optionSize = size === 'md' ? 'px-3 py-2.5 text-[14px]' : 'px-3 py-2 text-[12px]';

  return (
    <div ref={rootRef} className="relative">
      <PickerTrigger
        ref={triggerRef}
        label={selected ? `${label}，当前 ${selected.label}` : `${label}，未选择`}
        text={displayText}
        isPlaceholder={showPlaceholder}
        hasPopup="listbox"
        expanded={open}
        controls={open ? menuId : undefined}
        size={size}
        onClick={() => (open ? close() : openMenu())}
      />

      {/* 面板挂到 body：抽屉内部是滚动容器，留在原地会被裁切；fixed 定位也不受父级 transform 影响 */}
      {open && position &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="listbox"
            aria-label={label}
            onKeyDown={onMenuKeyDown}
            style={{
              left: position.left,
              width: position.width,
              maxHeight: position.maxHeight,
              top: position.top,
              bottom: position.bottom,
            }}
            className="fixed z-[60] overflow-y-auto overscroll-contain rounded-lg border border-edge bg-panel p-1 anim-fade [box-shadow:var(--modal-shadow)]"
          >
            {options.length === 0 && (
              <p className="px-3 py-2 text-[12px] text-muted">暂无可选项</p>
            )}
            {options.map((option, index) => {
              const active = option.value === value;
              return (
                <button
                  key={option.value}
                  ref={(node) => {
                    optionRefs.current[index] = node;
                  }}
                  type="button"
                  role="option"
                  aria-selected={active}
                  tabIndex={-1}
                  onClick={() => {
                    onChange(option.value);
                    close(true);
                  }}
                  onKeyDown={(event) => {
                    // 选项是 tabIndex=-1 的程序化焦点，Enter / 空格显式选中，保证键盘可达
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    onChange(option.value);
                    close(true);
                  }}
                  className={`block w-full whitespace-nowrap rounded text-left leading-none transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/60 ${optionSize} ${
                    active
                      ? 'bg-accent font-semibold text-[color:var(--on-accent)]'
                      : 'text-muted hover:bg-panel-hi hover:text-main'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </div>
  );
}
