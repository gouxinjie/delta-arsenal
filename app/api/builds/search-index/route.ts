/**
 * @route GET /api/builds/search-index
 * @description 改枪码搜索索引接口：读取运行时库 data/builds.db，下发给全局搜索弹窗。
 *              改枪码会随录入实时变化，不能像弹药 / 武器那样写进构建期的 public/search-index.json，
 *              因此单独提供运行时接口；只返回搜索需要的字段，不暴露备注以外的存档信息。
 * @author gouxinjie
 * @created 2026-12-03
 */

import { getBuildSearchItems } from '@/lib/build-codes';
import type { BuildSearchIndexResult, BuildSearchItem } from '@/types/build-code';

/** 运行时读取 builds.db，禁止静态化，保证刚录入的方案立刻可搜 */
export const dynamic = 'force-dynamic';

/** 单次下发上限：当前方案量级为两位数，留出约十倍余量；超出即截断并留日志，避免响应无限膨胀 */
const MAX_ITEMS = 500;

/**
 * 构造统一响应
 * @param body - 响应体
 * @param status - HTTP 状态码
 * @returns 带 no-store 的 JSON 响应
 */
function json(body: BuildSearchIndexResult, status: number): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * 读取改枪码搜索索引
 * @returns 统一响应体；成功时 data.builds 为全部方案的搜索条目
 */
export function GET(): Response {
  try {
    const all = getBuildSearchItems();
    // 截断只影响极端数据量，正常量级下与全量一致
    if (all.length > MAX_ITEMS) {
      console.warn(`[api/builds/search-index] 方案数 ${all.length} 超过下发上限 ${MAX_ITEMS}，已截断`);
    }
    const builds: BuildSearchItem[] = all.slice(0, MAX_ITEMS);
    return json({ success: true, code: 0, message: 'ok', data: { builds } }, 200);
  } catch (error) {
    // 运行时库暂不可读时不能拖垮整个搜索：前端会保留弹药 / 武器结果并记录降级日志
    console.error('[api/builds/search-index] 读取改枪码索引失败', error);
    return json({ success: false, code: 500, message: '改枪码搜索索引读取失败' }, 500);
  }
}
