/**
 * @component WeaponPickerDialog
 * @description 枪械选择弹窗：左栏武器分类、右栏该分类下的武器，两者都是「选中有强调色实底」的互斥选项，
 *              底部取消 / 确认后一次性生效，Esc / 遮罩点击 / 右上角关闭均视为取消（不改动已选值）。
 *              改枪码列表的「按枪械筛选」与录入器的「枪械」字段共用本组件：
 *              筛选场景保留右栏「全部」（清除筛选），录入场景关掉「全部」，未选枪械时确认按钮禁用。
 * @author gouxinjie
 * @created 2026-12-02
 * @updated 2026-12-02（抽为公共组件，支持录入场景）
 */
'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { IconCross } from '@/components/commons/icons';
import { useOverlay } from '@/hooks/useOverlay';
import type { WeaponPickerGroup } from '@/lib/weapon-picker';

/** 左栏「全部」分类的固定名（同时作为未命中分类时的回落项） */
const ALL_CATEGORY = '全部';
/** 右栏「全部」选项的值（仅筛选场景使用） */
const ALL_VALUE = 'all';

/** WeaponPickerDialog 组件入参 */
interface WeaponPickerDialogProps {
  /** 分类分组数据，数组顺序即左栏展示顺序 */
  groups: readonly WeaponPickerGroup[];
  /** 已生效的值：筛选场景为武器展示名或 'all'，录入场景为武器展示名（未选为空串） */
  value: string;
  /** 取消 / 关闭回调（遮罩、Esc、取消按钮、右上角关闭共用） */
  onClose: () => void;
  /**
   * 确认回调
   * @param weapon - 选中的武器展示名；筛选场景下 'all' 表示清除枪械筛选
   */
  onConfirm: (weapon: string) => void;
  /**
   * 弹窗标题
   * @default '选择枪械分类'
   */
  title?: string;
  /**
   * 右栏是否提供「全部」选项（筛选场景需要，录入场景应关闭）
   * @default true
   */
  allOption?: boolean;
}

export default function WeaponPickerDialog({
  groups,
  value,
  onClose,
  onConfirm,
  title = '选择枪械分类',
  allOption = true,
}: WeaponPickerDialogProps) {
  // 复用抽屉 / 搜索弹窗的行为：滚动锁定、Esc 关闭、Tab 焦点陷阱、关闭后焦点归还。
  // 打开本弹窗时可能已有一个抽屉在监听键盘（录入器场景），因此改为捕获阶段接管：
  // 否则抽屉会先把 Esc 吃掉（连抽屉一起关），Tab 也会被抽屉的焦点陷阱抢回。
  const panelRef = useOverlay<HTMLDivElement>(true, onClose, true);
  const titleId = useId();

  /** 当前已生效的值落在哪个分类（切场景后枪械失效、或录入器尚未选择时回落到「全部」） */
  const valueCategory = useMemo(
    () => groups.find((group) => group.weapons.includes(value))?.category ?? ALL_CATEGORY,
    [groups, value]
  );
  /** 左栏草稿分类：确认前不影响外部状态 */
  const [draftCategory, setDraftCategory] = useState(valueCategory);
  /** 右栏草稿武器：筛选场景 'all' 表示该分类下全部，录入场景空串表示尚未选择 */
  const [draftWeapon, setDraftWeapon] = useState(value);

  /** 全部分类的武器铺平，供「全部」分类复用 */
  const allWeapons = useMemo(() => groups.flatMap((group) => group.weapons), [groups]);

  /** 左栏分类列表：固定「全部」+ 图鉴分类 */
  const categories = useMemo(
    () => [ALL_CATEGORY, ...groups.map((group) => group.category)],
    [groups]
  );
  /** 左栏分类按钮，方向键移动焦点用 */
  const categoryRefs = useRef<(HTMLButtonElement | null)[]>([]);
  /** 右栏武器按钮，方向键移动焦点用 */
  const weaponRefs = useRef<(HTMLButtonElement | null)[]>([]);
  /** 打开时优先聚焦的分类（当前生效值所属分类） */
  const initialFocusRef = useRef<HTMLButtonElement | null>(null);

  // useOverlay 先把焦点放到面板容器上，这里再落到分类项：
  // 键盘用户打开弹窗后可直接用方向键浏览，不必先 Tab 过右上角关闭按钮
  useEffect(() => {
    initialFocusRef.current?.focus({ preventScroll: true });
  }, []);

  /** 右栏当前可见的武器：分类为「全部」时展示全量 */
  const visibleWeapons =
    draftCategory === ALL_CATEGORY
      ? allWeapons
      : (groups.find((group) => group.category === draftCategory)?.weapons ?? allWeapons);

  /**
   * 切换分类时草稿归位
   * @description 已生效值属于目标分类就保留（否则用户为了确认同一个值还得重新点一遍）；
   *              不属于时筛选场景回到「全部」、录入场景清空（未选武器不能确认）
   */
  const pickCategory = useCallback(
    (category: string) => {
      setDraftCategory(category);
      const categoryWeapons =
        category === ALL_CATEGORY
          ? allWeapons
          : (groups.find((group) => group.category === category)?.weapons ?? []);
      const keepValue = value !== '' && categoryWeapons.includes(value);
      setDraftWeapon(keepValue ? value : allOption ? ALL_VALUE : '');
    },
    [allOption, allWeapons, groups, value]
  );

  if (typeof document === 'undefined') return null;

  /** 录入场景未选武器时不允许确认；筛选场景的 'all' 是合法值 */
  const confirmDisabled = !allOption && !draftWeapon;
  /** 右栏选项值：筛选场景先铺一条「全部」 */
  const weaponValues = allOption ? [ALL_VALUE, ...visibleWeapons] : visibleWeapons;

  /** 选项通用样式：选中为强调色实底（参考游戏内枪械分类面板），未选中悬停提亮一档 */
  const optionClass = (active: boolean): string =>
    `w-full rounded px-3 py-2.5 text-left text-[13px] leading-none transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/60 ${
      active
        ? 'bg-accent font-semibold text-[color:var(--on-accent)]'
        : 'text-muted hover:bg-panel-hi hover:text-main'
    }`;

  /**
   * 左栏键盘：上下切换分类、右方向键进入武器栏、Home/End 跳首尾
   * @param event - 分类按钮上的键盘事件
   * @param index - 当前分类下标
   */
  const onCategoryKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number
  ): void => {
    const last = categories.length - 1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next =
        event.key === 'ArrowDown' ? (index === last ? 0 : index + 1) : index === 0 ? last : index - 1;
      categoryRefs.current[next]?.focus();
      return;
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      // 进入右栏：草稿项在当前列表里就落到它上面，否则落到第一项
      weaponRefs.current[Math.max(0, weaponValues.indexOf(draftWeapon))]?.focus();
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      categoryRefs.current[event.key === 'Home' ? 0 : last]?.focus();
    }
  };

  /**
   * 右栏键盘：上下切换武器、左方向键回到分类栏、Home/End 跳首尾
   * @param event - 武器按钮上的键盘事件
   * @param index - 当前武器下标
   */
  const onWeaponKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number): void => {
    const last = weaponValues.length - 1;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next =
        event.key === 'ArrowDown' ? (index === last ? 0 : index + 1) : index === 0 ? last : index - 1;
      weaponRefs.current[next]?.focus();
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      categoryRefs.current[Math.max(0, categories.indexOf(draftCategory))]?.focus();
      return;
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      weaponRefs.current[event.key === 'Home' ? 0 : last]?.focus();
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[color:var(--overlay)] px-3 anim-fade"
      onClick={onClose}
    >
      {/* 宽 680 / 高 80dvh 的居中面板：头部标题 + 双栏列表 + 底部操作条 */}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        className="tac-panel tac-panel-plain flex h-[min(560px,80dvh)] w-full max-w-[680px] flex-col overflow-hidden rounded-xl outline-none [box-shadow:var(--modal-shadow)]"
      >
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-edge px-4 py-3">
          <h2 id={titleId} className="text-[14px] font-semibold tracking-wide text-main">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭枪械选择"
            className="-mr-1 flex h-7 w-7 items-center justify-center rounded text-muted transition-colors hover:bg-panel-hi hover:text-main focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
          >
            <IconCross className="h-3.5 w-3.5" />
          </button>
        </header>

        {/* 双栏：左栏固定窄宽只放分类，右栏占满剩余宽度并独立滚动 */}
        <div className="flex min-h-0 flex-1">
          <div
            role="group"
            aria-label="枪械分类"
            className="w-[38%] shrink-0 overflow-y-auto overscroll-contain border-r border-edge p-2 sm:w-52"
          >
            {categories.map((category, index) => {
              const active = draftCategory === category;
              return (
                <button
                  key={category}
                  ref={(node) => {
                    categoryRefs.current[index] = node;
                    // 弹窗打开时焦点落到当前生效值所属分类上（仅首次挂载时该 ref 生效）
                    if (category === valueCategory) initialFocusRef.current = node;
                  }}
                  type="button"
                  aria-pressed={active}
                  tabIndex={active ? 0 : -1}
                  onClick={() => pickCategory(category)}
                  onKeyDown={(event) => {
                    // 显式处理 Enter / 空格，避免依赖不同浏览器的按钮激活时机
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      pickCategory(category);
                      return;
                    }
                    onCategoryKeyDown(event, index);
                  }}
                  className={`${optionClass(active)} mb-0.5`}
                >
                  {category}
                </button>
              );
            })}
          </div>

          <div
            role="group"
            aria-label="武器列表"
            className="min-w-0 flex-1 overflow-y-auto overscroll-contain p-2"
          >
            {weaponValues.map((weapon, index) => {
              const label = weapon === ALL_VALUE ? '全部' : weapon;
              const active = draftWeapon === weapon;
              return (
                <button
                  key={weapon}
                  ref={(node) => {
                    weaponRefs.current[index] = node;
                  }}
                  type="button"
                  aria-pressed={active}
                  tabIndex={active ? 0 : -1}
                  onClick={() => setDraftWeapon(weapon)}
                  onKeyDown={(event) => {
                    // 同左栏：Enter / 空格直接选中，避免依赖浏览器默认激活
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setDraftWeapon(weapon);
                      return;
                    }
                    onWeaponKeyDown(event, index);
                  }}
                  className={`${optionClass(active)} mb-0.5`}
                  title={label}
                >
                  <span className="block truncate">{label}</span>
                </button>
              );
            })}
            {weaponValues.length === 0 && (
              <p className="px-3 py-2 text-[12px] text-muted">暂无可选武器</p>
            )}
          </div>
        </div>

        {/* 底部操作条：取消保持当前值，确认才写入草稿选择 */}
        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-edge px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-edge bg-panel-hi px-5 py-2 text-[13px] text-muted transition-colors hover:text-main focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => onConfirm(draftWeapon)}
            disabled={confirmDisabled}
            className="rounded bg-accent px-5 py-2 text-[13px] font-semibold text-[color:var(--on-accent)] transition-[filter] hover:brightness-110 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:brightness-100"
          >
            确认
          </button>
        </footer>
      </div>
    </div>,
    document.body
  );
}
