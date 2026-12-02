/**
 * 枪械选择弹窗（分类 → 武器）的数据整理
 * @description 改枪码筛选与录入器共用一份分组口径：左栏按类别分组，右栏为该类别下的武器名。
 *              类别顺序与武器图鉴的分类 Tab 同源（WEAPON_CATEGORY_ORDER），
 *              未登记类别（如数据库缺分类时的「其他」）统一沉底；组内与类别之间按中文顺序排序；
 *              同名武器只保留一次（方案里的别名可能与图鉴枪名重合）。
 * @author gouxinjie
 * @created 2026-12-02
 * @updated 2026-12-02
 */

import { WEAPON_CATEGORY_ORDER } from '@/constants/weapon';
import type { BuildWeaponOption } from '@/types/build-code';

/** 弹窗左栏一项 = 右栏一组武器 */
export interface WeaponPickerGroup {
  /** 分类名（步枪 / 冲锋枪 / 精确射手步枪…） */
  category: string;
  /** 该分类下的武器展示名，调用方可直接渲染 */
  weapons: string[];
}

/** 武器表之外需补入分组的条目（如方案里存在、图鉴未收录的枪名） */
export interface WeaponPickerExtra {
  /** 所属类别，缺省记为「其他」 */
  category?: string;
  /** 武器展示名 */
  name: string;
}

/**
 * 把武器按类别整理成弹窗分组
 * @param weapons - 数据库全量武器（弹药/武器表读取结果）
 * @param extras - 额外补入的武器名（可选；用于让未收录进武器表的方案仍可被筛到）
 * @returns 分组数组，顺序即可直接渲染的左栏顺序；无武器的类别不会出现
 */
export function buildWeaponGroups(
  weapons: readonly BuildWeaponOption[],
  extras: readonly WeaponPickerExtra[] = []
): WeaponPickerGroup[] {
  /** 分类 -> 武器名集合（Set 保证同名只记一次） */
  const grouped = new Map<string, Set<string>>();
  /** 已收录的枪名，用于跨分类去重 */
  const known = new Set<string>();

  /**
   * 把一把枪放进对应分类
   * @param category - 分类名，空值回退为「其他」
   * @param name - 武器展示名
   */
  const add = (category: string, name: string): void => {
    if (!name || known.has(name)) return;
    known.add(name);
    const names = grouped.get(category || '其他');
    if (names) names.add(name);
    else grouped.set(category || '其他', new Set([name]));
  };

  for (const weapon of weapons) add(weapon.category, weapon.name);
  for (const extra of extras) add(extra.category ?? '', extra.name);

  /**
   * 类别排序值
   * @param category - 分类名
   * @returns 已登记类别返回常量下标，未登记的统一排在最后
   */
  const orderOf = (category: string): number => {
    const index = WEAPON_CATEGORY_ORDER.indexOf(category);
    return index < 0 ? WEAPON_CATEGORY_ORDER.length : index;
  };

  return [...grouped.entries()]
    .sort(([a], [b]) => orderOf(a) - orderOf(b) || a.localeCompare(b, 'zh'))
    .map(([category, names]) => ({
      category,
      weapons: [...names].sort((a, b) => a.localeCompare(b, 'zh')),
    }));
}
