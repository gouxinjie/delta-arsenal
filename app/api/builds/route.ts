/**
 * @route POST/PUT /api/builds
 * @description 改枪码写入接口：口令鉴权 → 字段归一 → 改枪码查重 → 写入 data/builds.db → 失效页面缓存。
 *              POST 新增、PUT 按 id 更新（编辑不改变 id），两者共用同一套口令与归一逻辑。
 *              站点没有用户系统，写入权限完全由 BUILDS_WRITE_TOKEN 环境变量控制；
 *              未配置该变量时一律拒绝（fail closed），避免误开放成任何人都能灌数据的接口。
 * @author gouxinjie
 * @created 2026-11-27
 * @updated 2026-12-02（新增 PUT 更新）
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { normalizeRecord } from '@/lib/build-codes';
import {
  buildCodeExists,
  buildCodeTakenByOther,
  buildRecordExists,
  insertBuildRecord,
  nextAvailableId,
  updateBuildRecord,
} from '@/lib/builds-db';
import type { BuildCodeRecord, BuildCodeWriteResult } from '@/types/build-code';

/** 请求体上限：一条方案几百字节，8KB 足够拦住异常大包 */
const MAX_BODY_BYTES = 8 * 1024;

/**
 * 失效单个方案详情页缓存
 * @param id - 方案 id（可能含中文 / 空格）
 * @description Next 的隐式缓存 tag 取自请求 URL 的 pathname（保留百分号编码），
 *              而 revalidatePath 只按传入字符串拼 tag、不做编码归一，因此原文与编码两种写法各失效一次，
 *              保证中文 id 的方案改动后详情页立即刷新（另有 60s ISR 兜底）
 */
function revalidateBuildDetail(id: string): void {
  revalidatePath(`/builds/${id}`);
  revalidatePath(`/builds/${encodeURIComponent(id)}`);
}

/**
 * 刷新写入后受影响的页面缓存
 * @param id - 方案 id（可能含中文 / 空格）
 * @description 仅在数据已经落库后调用；缓存刷新属于「锦上添花」，
 *              失败时只记日志、不改变写入结果，否则用户会看到「失败」却已入库，
 *              重试时又撞上 409「已收录」，语义自相矛盾（详情页另有 60s ISR 兜底）
 */
function refreshPages(id: string): void {
  try {
    revalidatePath('/builds');
    revalidateBuildDetail(id);
    revalidatePath('/');
  } catch (error) {
    console.error('[api/builds] 页面缓存刷新失败（数据已写入，等待 ISR 兜底）', error);
  }
}

/**
 * 判断异常是否为唯一索引冲突
 * @param error - 捕获到的异常
 * @returns code 列重复（SQLITE_CONSTRAINT_UNIQUE）时返回 true
 * @description better-sqlite3 的 SqliteError 在扩展码层面区分 UNIQUE 与 PRIMARYKEY：
 *              只有 code 重复才对应「已收录」，主键撞车属于并发分配 id，不能误报成同码
 */
function isUniqueViolation(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return (error as Error & { code?: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE';
}

/**
 * 校验写入口令
 * @param request - 原始请求
 * @returns 口令正确返回 true；未配置口令或口令为空一律 false
 * @description 两侧先做 sha256 再定长比较，避免通过响应耗时与长度差异探测口令
 */
function isAuthorized(request: Request): boolean {
  const expected = process.env.BUILDS_WRITE_TOKEN;
  if (!expected) return false;

  const header = request.headers.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return false;

  const given = createHash('sha256').update(token).digest();
  const want = createHash('sha256').update(expected).digest();
  return timingSafeEqual(given, want);
}

/**
 * 构造统一响应
 * @param body - 响应体
 * @param status - HTTP 状态码
 * @returns 带 no-store 的 JSON 响应
 */
function json(body: BuildCodeWriteResult, status: number): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * 写入一条改枪码方案
 * @param request - POST 请求，body 为 BuildCodeRecord，header 需带 Authorization: Bearer <口令>
 * @returns 统一响应体；成功时 data.id 为最终写入的记录 id
 */
export async function POST(request: Request): Promise<Response> {
  if (!process.env.BUILDS_WRITE_TOKEN) {
    return json(
      { success: false, code: 503, message: '服务端未配置 BUILDS_WRITE_TOKEN，已拒绝写入' },
      503
    );
  }
  if (!isAuthorized(request)) {
    return json({ success: false, code: 401, message: '写入口令不正确' }, 401);
  }

  const declaredLength = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return json({ success: false, code: 413, message: '请求体过大' }, 413);
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ success: false, code: 400, message: '请求体不是合法 JSON' }, 400);
  }

  // 与读取路径共用同一个归一函数：脏字段在这里被拦下，不会写进库
  const record = normalizeRecord(payload as BuildCodeRecord);
  if (!record) {
    return json(
      { success: false, code: 400, message: '记录不完整：枪械、场景、改枪码缺一不可' },
      400
    );
  }

  try {
    // 同一串改枪码只保留一条，避免连点两次产生重复方案
    if (buildCodeExists(record.code)) {
      return json({ success: false, code: 409, message: '这套改枪码已收录，无需重复录入' }, 409);
    }

    // 方案名相同的不同枪械可能撞 id，这里自动追加 -2 / -3
    const id = nextAvailableId(record.id);
    insertBuildRecord({ ...record, id });

    // 数据已落库：refreshPages 内部吞掉缓存异常，不能让「已入库」被刷新失败改写成 500
    refreshPages(id);

    return json({ success: true, code: 0, message: '已入库', data: { id } }, 200);
  } catch (error) {
    // 唯一索引是并发场景的最后一道兜底：查重与插入之间存在窗口，命中后按「已收录」返回
    if (isUniqueViolation(error)) {
      return json({ success: false, code: 409, message: '这套改枪码已收录，无需重复录入' }, 409);
    }
    console.error('[api/builds] 写入失败', error);
    return json({ success: false, code: 500, message: '写入失败，请稍后重试' }, 500);
  }
}

/**
 * 更新一条改枪码方案
 * @param request - PUT 请求，body 为带原 id 的 BuildCodeRecord，header 需带 Authorization: Bearer <口令>
 * @returns 统一响应体；成功时 data.id 为记录 id
 * @description 记录 id 不变，方案名 / 枪械 / 日期改动只更新字段；
 *              改枪码若与其他记录重复则拒绝，避免同码两套方案
 */
export async function PUT(request: Request): Promise<Response> {
  if (!process.env.BUILDS_WRITE_TOKEN) {
    return json(
      { success: false, code: 503, message: '服务端未配置 BUILDS_WRITE_TOKEN，已拒绝写入' },
      503
    );
  }
  if (!isAuthorized(request)) {
    return json({ success: false, code: 401, message: '写入口令不正确' }, 401);
  }

  const declaredLength = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return json({ success: false, code: 413, message: '请求体过大' }, 413);
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ success: false, code: 400, message: '请求体不是合法 JSON' }, 400);
  }

  const record = normalizeRecord(payload as BuildCodeRecord);
  if (!record) {
    return json(
      { success: false, code: 400, message: '记录不完整：枪械、场景、改枪码缺一不可' },
      400
    );
  }

  try {
    if (!buildRecordExists(record.id)) {
      return json({ success: false, code: 404, message: '这条方案已不存在，请刷新页面' }, 404);
    }
    if (buildCodeTakenByOther(record.code, record.id)) {
      return json({ success: false, code: 409, message: '这套改枪码已被其他方案使用' }, 409);
    }

    if (!updateBuildRecord(record)) {
      return json({ success: false, code: 404, message: '这条方案已不存在，请刷新页面' }, 404);
    }

    // 数据已落库：refreshPages 内部吞掉缓存异常，保存结果不因刷新失败变成 500
    refreshPages(record.id);

    return json({ success: true, code: 0, message: '已保存修改', data: { id: record.id } }, 200);
  } catch (error) {
    // 并发编辑时「查重 → 更新」之间仍可能被插入同码记录，由唯一索引兜底
    if (isUniqueViolation(error)) {
      return json({ success: false, code: 409, message: '这套改枪码已被其他方案使用' }, 409);
    }
    console.error('[api/builds] 更新失败', error);
    return json({ success: false, code: 500, message: '保存失败，请稍后重试' }, 500);
  }
}
