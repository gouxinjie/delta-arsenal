/**
 * 武器抽屉深链工具
 * @description 武器详情统一由 /weapons 页的抽屉承载，不再提供独立详情页；
 *              链接格式收敛在这里，避免搜索、弹药库、改枪码各自拼 hash 造成漂移
 * @author gouxinjie
 * @created 2026-12-03
 */

/** 抽屉深链的 hash 前缀 */
const DRAWER_HASH_PREFIX = '#weapon-';

/**
 * 生成武器抽屉深链
 * @param weaponId - 武器 objectID
 * @returns 形如 `/weapons#weapon-18010000010` 的站内地址
 */
export function weaponDrawerHref(weaponId: string): string {
  return `/weapons${DRAWER_HASH_PREFIX}${encodeURIComponent(weaponId)}`;
}

/**
 * 从 location.hash 解析武器 id
 * @param hash - 当前地址的 hash（含 #）
 * @returns 武器 objectID；不是抽屉深链或编码非法时返回空串
 */
export function parseWeaponDrawerHash(hash: string): string {
  if (!hash.startsWith(DRAWER_HASH_PREFIX)) return '';
  try {
    return decodeURIComponent(hash.slice(DRAWER_HASH_PREFIX.length));
  } catch {
    return '';
  }
}
