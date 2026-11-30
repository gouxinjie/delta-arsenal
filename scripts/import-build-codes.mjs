// 三角洲军械库 — 改枪码种子导入脚本
// 把 constants/build-codes.json（种子 + 人工备份）幂等合并进运行时库 data/builds.db。
// 适用场景：
//   1. 线上库已完成首次播种后，种子文件新增了整理好的改枪码（INSERT OR IGNORE，只补新条目）；
//   2. builds.db 意外丢失后的人工恢复（lib/builds-db 只在表为空时自动播种，标记存在后不再还原）。
// 可重复执行：已存在的 id / code 不会产生副本，也不会覆盖运行时库里的已有修改。

import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

// 版本守卫：better-sqlite3 原生模块按 Node 22 ABI 编译，
// 用 Node 20 运行会在 `new Database()` 时直接原生崩溃（0xC0000005，无 JS 堆栈），此处提前给出可读报错
const NODE_MAJOR = Number(process.versions.node.split('.')[0]);
if (NODE_MAJOR < 22) {
  console.error(`[FATAL] 导入脚本需要 Node >= 22（当前 ${process.version}），请切换版本后重试`);
  process.exit(1);
}

const ROOT = path.resolve(import.meta.dirname, '..');
const SEED_PATH = path.join(ROOT, 'constants', 'build-codes.json');
const DB_PATH = path.join(ROOT, 'data', 'builds.db');

/** meta 表里「播种标记」的键，与 lib/builds-db.ts 保持一致 */
const SEED_KEY = 'seeded_from_json';

/** meta 表里记录「最后整理时间」的键 */
const UPDATED_KEY = 'updatedAt';

if (!fs.existsSync(DB_PATH)) {
  console.error(`[FATAL] 未找到运行时库 ${DB_PATH}，请先通过 pnpm run dev / build 触发一次建库`);
  process.exit(1);
}

const file = JSON.parse(fs.readFileSync(SEED_PATH, 'utf-8'));
const items = Array.isArray(file.items) ? file.items : [];
if (items.length === 0) {
  console.error('[FATAL] 种子文件没有可导入的记录，请检查 constants/build-codes.json');
  process.exit(1);
}

const db = new Database(DB_PATH);
db.pragma('busy_timeout = 10000');
db.pragma('journal_mode = WAL');
// 建表语句与 lib/builds-db.ts 的 schema 完全一致，保证空库也能直接恢复
db.exec(`
  CREATE TABLE IF NOT EXISTS builds (
    id TEXT PRIMARY KEY,
    title TEXT,
    weapon TEXT NOT NULL,
    scenario TEXT NOT NULL,
    price INTEGER,
    code TEXT NOT NULL,
    featured INTEGER NOT NULL DEFAULT 0,
    created_at TEXT,
    note TEXT,
    tags TEXT,
    author TEXT,
    source TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_builds_scenario ON builds(scenario);
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
`);

const upsertMeta = db.prepare(
  'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
);

/**
 * 把种子记录拍平成数据库行（口径与 lib/builds-db.ts 的 toRow 一致）
 * @param record - 种子文件里的单条记录
 * @param now - 本次写入时间（ISO 字符串）
 * @returns 行对象；必填字段缺失时返回 null
 */
function toRow(record, now) {
  if (!record || typeof record.id !== 'string' || !record.id.trim()) return null;
  if (typeof record.weapon !== 'string' || !record.weapon.trim()) return null;
  if (typeof record.code !== 'string' || !record.code.trim()) return null;
  if (typeof record.scenario !== 'string' || !record.scenario.trim()) return null;
  return {
    id: record.id.trim(),
    title: record.title?.trim() || null,
    weapon: record.weapon.trim(),
    scenario: record.scenario,
    price:
      typeof record.price === 'number' && Number.isFinite(record.price) && record.price >= 0
        ? Math.round(record.price)
        : null,
    code: record.code.trim(),
    featured: record.featured === true ? 1 : 0,
    created_at: record.createdAt?.trim() || null,
    note: record.note?.trim() || null,
    tags: Array.isArray(record.tags) && record.tags.length > 0 ? JSON.stringify(record.tags) : null,
    author: record.author ?? null,
    source: record.source ?? null,
    updated_at: now,
  };
}

const insert = db.prepare(`
  INSERT OR IGNORE INTO builds (
    id, title, weapon, scenario, price, code, featured,
    created_at, note, tags, author, source, updated_at
  ) VALUES (
    @id, @title, @weapon, @scenario, @price, @code, @featured,
    @created_at, @note, @tags, @author, @source, @updated_at
  )
`);

const now = new Date().toISOString();
let imported = 0;
let skippedInvalid = 0;
let existed = 0;

db.transaction(() => {
  for (const item of items) {
    const row = toRow(item, now);
    if (!row) {
      skippedInvalid += 1;
      continue;
    }
    const result = insert.run(row);
    if (result.changes > 0) imported += 1;
    else existed += 1;
  }

  // 已播种的库不再补写播种标记（避免重置 lib/builds-db 的首次播种状态语义）
  const seeded = db.prepare('SELECT value FROM meta WHERE key = ?').get(SEED_KEY);
  if (!seeded) upsertMeta.run(SEED_KEY, now);

  // 整理时间只在种子文件更新时向前推进，防止旧文件把新时间倒回去
  if (file.updatedAt) {
    const current = db.prepare('SELECT value FROM meta WHERE key = ?').get(UPDATED_KEY);
    if (!current?.value || file.updatedAt > current.value.slice(0, 10)) {
      upsertMeta.run(UPDATED_KEY, file.updatedAt);
    }
  }
})();

console.log(`[build-codes] 导入完成：新增 ${imported} 条，已存在 ${existed} 条，字段缺失跳过 ${skippedInvalid} 条`);
db.close();
