// 三角洲军械库 — 数据同步脚本 (M1)
// 拉取三源 → 统一 schema → 写入 SQLite (data/delta.db)
// 可重复执行：全量重建。任一源拉取失败时回退到本地缓存，缓存也没有则报错终止。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';

// 版本守卫：better-sqlite3 原生模块按 Node 22 ABI 编译，
// 用 Node 20 运行会在 `new Database()` 时直接原生崩溃（0xC0000005，无 JS 堆栈），此处提前给出可读报错
const NODE_MAJOR = Number(process.versions.node.split('.')[0]);
if (NODE_MAJOR < 22) {
  console.error(`[FATAL] sync 需要 Node >= 22（当前 ${process.version}），请切换版本后重试`);
  process.exit(1);
}

const ROOT = path.resolve(import.meta.dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'delta.db');
// 临时库：sync 全程写这里，收尾时原子 rename 覆盖主库（见写入段说明），
// 中途任何失败都不会破坏主库里的上一版完好快照
const DB_TMP = `${DB_PATH}.tmp`;

// 拉取缓存的新鲜度上限（天）：源站长期不可用时，过期缓存会把旧赛季数据静默写回线上
const CACHE_MAX_AGE_DAYS = 7;

// delta-force-core 实际安装版本（读 node_modules 内的 package.json，pnpm 的 symlink 也能跟随）；
// 读取失败回退 package.json 声明的版本范围。写死字符串会在升级包后让来源溯源信息失真
const DFC_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', 'delta-force-core', 'package.json'), 'utf-8'));
    return `delta-force-core@${pkg.version}`;
  } catch {
    return 'delta-force-core@0.8.0';
  }
})();

// 口径图标文件名真源与前端共用同一份 JSON（constants/caliber-icons.json），
// 避免「前端常量表 + 脚本映射表」两份数据各自维护而漂移
const CALIBER_ICON_FILES = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'constants', 'caliber-icons.json'), 'utf-8')
);

// 武器别名表：玩家口语 / 英文原名 -> 官方枪名（constants/weapon-aliases.json）。
// 官方枪名本身可能搜不到口语叫法（如「维克托」搜不到 Vector冲锋枪），别名随索引一起下发，
// 前端命中别名时仍展示官方枪名，避免出现站内不存在的枪名。
const WEAPON_ALIASES = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'constants', 'weapon-aliases.json'), 'utf-8')
);

// 改装槽位编号 -> 中文名真源（constants/slot-names.json），前端与 sync 共用一份。
// 补充源（dfc / tierlist）只给得出 socket 编号，因此按本表裁剪：字典里没有的编号不落库，
// 否则页面会渲染成「槽位 73」这类占位文本（DFD 主源保留原始编号，由前端兜底，避免丢数据）。
const SLOT_NAMES = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'constants', 'slot-names.json'), 'utf-8')
);

// 武器社区分级（一级枪 ~ 四级枪）真源（constants/weapon-grades.json）。
// 该分级是社区按「基础属性 + 改装上限」总结的实用划分，非官方品质系统，
// 因此只在站内做辅助标注：未登记 / 非法等级的武器一律写 0，前端不展示徽标。
const WEAPON_GRADES = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'constants', 'weapon-grades.json'), 'utf-8')
);
const GRADE_BY_ID = WEAPON_GRADES.grades ?? {};

/**
 * 查询武器社区分级
 * @param {string} id - 武器 objectID
 * @returns {number} 1-4 级；未登记或等级非法时返回 0（前端据此不展示徽标）
 */
function resolveGrade(id) {
  const grade = Number(GRADE_BY_ID[id]);
  return Number.isInteger(grade) && grade >= 1 && grade <= 4 ? grade : 0;
}

/**
 * 槽位编号列表去重并归一为字符串
 * @param {Array<{socket_id?: number, slotID?: string}>} sockets - DFD accessory 或 tierlist sockets
 * @param {boolean} knownOnly - 是否只保留 SLOT_NAMES 已登记的编号（补充源用 true）
 * @returns {string[]} 去重后的槽位编号数组，按编号升序；已知项不足一半时返回空数组
 */
function normalizeSlots(sockets, knownOnly) {
  const unique = [...new Set(
    (sockets ?? []).map((s) => String(s.socket_id ?? s.slotID ?? '')).filter(Boolean)
  )];
  if (!knownOnly) return unique.sort((a, b) => Number(a) - Number(b));
  const known = unique.filter((id) => SLOT_NAMES[id]);
  // 已知项不足一半，说明该武器走的是另一套配件体系（如复合弓的弓专用件编号与枪械撞号），
  // 落库只会得到错标的槽位，整把跳过、由前端显示「暂无槽位数据」
  if (known.length * 2 < unique.length) return [];
  return known.sort((a, b) => Number(a) - Number(b));
}

const SOURCES = {
  guns: 'https://cdn.jsdelivr.net/gh/jiansenc/DeltaForceData@main/public/json/gun/gunRifle.json',
  ammo: 'https://cdn.jsdelivr.net/gh/AVA-2568/delta-gun-tierlist@main/data/game/ammo.json',
  tierWeapons: 'https://cdn.jsdelivr.net/gh/AVA-2568/delta-gun-tierlist@main/data/game/weapons.json',
  // 元数据源：数据集版本与上游同步时间，仅用于版本标注与变化检测，拉取失败不阻塞主流程
  provenance: 'https://cdn.jsdelivr.net/gh/AVA-2568/delta-gun-tierlist@main/data/game/provenance.json',
};

/**
 * 实战榜单源：上游按「护甲档-弹药档」场景，给出每把武器在贴脸/近距/中距/远距各档的梯队（T0/T1/T2…）。
 * 文件名含中文，必须 encodeURI 后再请求 jsDelivr（裸中文会被 CDN 判为无效 URL）。
 */
const RANKING_DATA_BASE = 'https://cdn.jsdelivr.net/gh/AVA-2568/delta-gun-tierlist@main/data';
const RANKING_SCENARIOS = {
  '护甲4弹药4': `${RANKING_DATA_BASE}/${encodeURI('榜单/护甲4弹药4-实战.json')}`,
  '护甲4弹药5': `${RANKING_DATA_BASE}/${encodeURI('榜单/护甲4弹药5-实战.json')}`,
  '护甲5弹药4': `${RANKING_DATA_BASE}/${encodeURI('榜单/护甲5弹药4-实战.json')}`,
  '护甲5弹药5': `${RANKING_DATA_BASE}/${encodeURI('榜单/护甲5弹药5-实战.json')}`,
  '护甲6弹药5': `${RANKING_DATA_BASE}/${encodeURI('榜单/护甲6弹药5-实战.json')}`,
};

/** 热门角标采用的主场景（最主流的对枪档位） */
const HOT_SCENARIO = '护甲5弹药5';

/** 命中即视为热门的梯队：任一距离档进入该列表即热门 */
const HOT_TIERS = ['T0'];

const TIER_BY_RARITY = { 白: 1, 绿: 2, 蓝: 3, 紫: 4, 橙: 5, 金: 5 };

/**
 * 数据集版本 -> 赛季标签映射。
 * provenance.json 的 dataset_version 形如 `20261105-weiguang.1`（日期-赛季代号.修订号），
 * 上游开新赛季会递增该值，必须在此补一行；未登记时会告警并把赛季标记为「未知」，
 * 避免站点继续挂着旧赛季标签而无人发现。
 */
const SEASON_BY_DATASET = {
  '20261105-weiguang.1': 'S12',
};

/**
 * 校验下载内容是否为可用的位图（PNG / JPEG / GIF / WebP 魔数）
 * 图片 CDN 在限流或维护时可能返回 HTML 错误页，直接落盘成 .png 会让前端显示破图
 * @param {Buffer} buf - 下载到的字节内容
 * @returns {boolean} 是否为有效图片
 */
function isImageBuffer(buf) {
  if (buf.length < 12) return false;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isGif = buf.subarray(0, 3).toString('ascii') === 'GIF';
  const isWebp =
    buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  return isPng || isJpeg || isGif || isWebp;
}

/**
 * 计算弹药关键字段指纹（id + 穿透等级 + 穿透矩阵），用于跨次同步比对数据是否变动
 * @param {Array<{ id: string, pen_level: number, matrix: object }>} rows - 弹药行
 * @returns {string} 16 位 sha256 指纹
 */
function ammoFingerprint(rows) {
  const payload = rows
    .map((a) => [a.id, a.pen_level, a.matrix])
    .sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 16);
}

/**
 * 从 provenance 解析数据集版本信息
 * @param {object|null} prov - provenance.json 内容（拉取失败为 null）
 * @returns {{ datasetVersion: string, datasetSyncedAt: string, season: string }}
 */
function resolveDataset(prov) {
  const datasetVersion = prov?.source?.dataset_version ?? 'unknown';
  const datasetSyncedAt = prov?.source?.synced_at ?? '';
  const season = SEASON_BY_DATASET[datasetVersion] ?? '未知';
  return { datasetVersion, datasetSyncedAt, season };
}

async function fetchJSON(key, url) {
  const cache = path.join(ROOT, 'tmp', `${key}_cache.json`);
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    fs.writeFileSync(cache, JSON.stringify(json));
    console.log(`  [OK] ${key} <- ${url}`);
    return json;
  } catch (e) {
    if (fs.existsSync(cache)) {
      // 缓存必须校验新鲜度：过期缓存回退会把旧 datasetVersion / season 写回线上，
      // 数量阈值通常仍能通过，页面会继续展示过期赛季且只有一行 warn
      const ageDays = Math.floor((Date.now() - fs.statSync(cache).mtimeMs) / 86400000);
      if (ageDays > CACHE_MAX_AGE_DAYS) {
        throw new Error(`${key} 拉取失败，且本地缓存已超过 ${CACHE_MAX_AGE_DAYS} 天（${ageDays} 天），拒绝回退: ${e.message}`);
      }
      console.warn(`  [WARN] ${key} 拉取失败(${e.message})，使用本地缓存（${ageDays} 天前）`);
      return JSON.parse(fs.readFileSync(cache, 'utf-8'));
    }
    throw new Error(`${key} 拉取失败且无缓存: ${e.message}`);
  }
}

/**
 * 口径写法归一表：武器源与弹药源用词不一致（.300 Blackout / 12 Gauge / 7.62x54 …），
 * 统一收敛到弹药表的写法，否则按口径匹配关联会整批丢失。
 * key 一律小写，value 为弹药表中的标准写法。
 */
const CALIBER_CANON = {
  '.300 blackout': '.300BLK',
  '.338': '.338 Lap Mag',
  '.338 lapua': '.338 Lap Mag',
  '.338 lap mag': '.338 Lap Mag',
  '.357': '.357 Magnum',
  '.357 magnum': '.357 Magnum',
  '.45': '.45ACP',
  '.45 acp': '.45ACP',
  '.45acp': '.45ACP',
  '.50': '.50AE',
  '.50ae': '.50AE',
  '.50 bmg': '.50 BMG',
  '12.7x99': '.50 BMG',
  '12.7x99mm': '.50 BMG',
  // ASh-12 的口径（dfc 源写 12.7x55mm，弹药表标准写法 12.7x55）；
  // 当前 tier 记录恰好兜底才未断链，一旦 tier 记录缺失会整批静默丢失，必须显式登记
  '12.7x55': '12.7x55',
  '12.7x55mm': '12.7x55',
  '12': '12Gauge',
  '12 gauge': '12Gauge',
  '12gauge': '12Gauge',
  '4.6x30': '4.6x30mm',
  '5.45x39': '5.45x39mm',
  '5.56x45': '5.56x45mm',
  '5.7x28': '5.7x28mm',
  '5.8x42': '5.8x42mm',
  '6.8x51': '6.8x51mm',
  '7.62x39': '7.62x39mm',
  '7.62x51': '7.62x51mm',
  '7.62x54': '7.62x54R',
  '7.62x54mm': '7.62x54R',
  '7.62x54r': '7.62x54R',
  // dfc 源的已知笔误（G3 战斗步枪）
  'mmo7.62x51': '7.62x51mm',
  '9x19': '9x19mm',
  '9x39': '9x39mm',
  '箭矢': '复合弓',
};

/**
 * 口径归一化：剥离 ammo 前缀 + 收敛两家数据源的写法差异
 * @param {string} c - 原始口径
 * @returns {string} 归一化后的口径（与弹药表口径可对齐）
 */
function normalizeCaliber(c) {
  if (!c) return '';
  const raw = c.replace(/^ammo/, '').trim();
  return CALIBER_CANON[raw.toLowerCase()] ?? raw;
}

/**
 * 武器名称归一化：跨源名称匹配用（dfc 名 / tierlist 名与官方名常有差异）
 * 规则：小写 → 去括号注释 → 去空格/连字符 → 去类别后缀词
 * @param {string} name - 原始武器名
 * @returns {string} 归一化后的名称 key
 */
function normalizeName(name) {
  if (!name) return '';
  return name
    .toLowerCase()
    .replace(/（[^）]*）|\([^)]*\)/g, '')
    .replace(/[\s\-—·]/g, '')
    .replace(/(紧凑)?突击步枪|战斗步枪|冲锋枪|射手步枪|重型?狙击步枪|杠杆(式)?步枪|霰弹枪|轻机枪|通用机枪|手枪|战术|弓/g, '');
}

// 归一化后仍不一致的跨源别名（tierlist weapons.json 名 -> 官方名）
const NAME_ALIAS = {
  马林: 'marlin', // 马林杠杆式步枪 vs Marlin杠杆步枪
};

/**
 * 从实战榜单提取热门武器 id
 * @description 榜单按配装条目给出 bands.<距离档>.tier，同一把枪可能有多条配装；
 *              任一条目任距离档命中 HOT_TIERS 即视为该武器热门
 * @param {object|null} ranking - 榜单 JSON（拉取失败为 null）
 * @returns {Set<string>} 命中的 weapon_id 集合
 */
function collectHotWeaponIds(ranking) {
  const hot = new Set();
  for (const w of ranking?.weapons ?? []) {
    const id = String(w.weapon_id ?? '');
    if (!id) continue;
    const hit = Object.values(w.bands ?? {}).some((band) => HOT_TIERS.includes(band?.tier));
    if (hit) hot.add(id);
  }
  return hot;
}

async function main() {
  console.log('== 三角洲军械库 sync 开始 ==');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(path.join(ROOT, 'tmp'), { recursive: true });

  // ---- 1. 拉取数据源 ----
  const gunsRaw = await fetchJSON('guns', SOURCES.guns);
  const ammoRaw = await fetchJSON('ammo', SOURCES.ammo);
  // tierlist weapons.json：含 88 把武器的官方 weapon_id，用于给补充源武器匹配官方图
  let tierWeapons = [];
  try {
    const tierRaw = await fetchJSON('tier_weapons', SOURCES.tierWeapons);
    tierWeapons = tierRaw.weapons ?? [];
    console.log(`  [OK] tierlist weapons ${tierWeapons.length} 条`);
  } catch (e) {
    // tier 源决定补充源武器的官方 weapon_id 与口径：降级会用 dfc 内部 id（如 ash12）写库，
    // 详情链接 / 图片路径 / 热门角标整批静默变化，而数量阈值（≥45 枪）察觉不到。必须终止而非降级。
    throw new Error(`tierlist weapons 源与本地缓存均不可用，官方 weapon_id 无法补齐，本次同步终止: ${e.message}`);
  }
  // provenance：数据集版本号与上游同步时间（仅用于版本标注与变化检测，失败不阻塞主流程）
  let provenance = null;
  try {
    provenance = await fetchJSON('provenance', SOURCES.provenance);
  } catch (e) {
    console.warn(`  [WARN] provenance 拉取失败，数据版本降级为未知: ${e.message}`);
  }
  // 实战榜单：图鉴 🔥 热门角标依据；拉取失败仅降级为「无热门标记」，不阻塞主流程
  let hotRanking = null;
  try {
    hotRanking = await fetchJSON('hot_ranking', RANKING_SCENARIOS[HOT_SCENARIO]);
  } catch (e) {
    console.warn(`  [WARN] 实战榜单拉取失败，热门标记降级为空: ${e.message}`);
  }
  const hotIds = collectHotWeaponIds(hotRanking);
  console.log(`  [OK] ${HOT_SCENARIO} 实战榜热门武器 ${hotIds.size} 把（${HOT_TIERS.join('/')}）`);
  // 归一化名称 -> 官方 tier 记录（weapon_id 与口径均以官方为准）
  // 同一武器在 tier 表可能有多条记录（同 id 多品阶），已核实：归一名称命中多条时 id 与口径均唯一，直接覆盖结果一致
  const TIER_BY_NAME = new Map(
    tierWeapons.map((w) => {
      const key = normalizeName(w.name);
      return [NAME_ALIAS[key] ?? key, w];
    })
  );

  const dfdWeapons = gunsRaw.jData.data.data.list;
  const tierAmmo = ammoRaw.ammo;

  // delta-force-core 作为武器补充源（本地 npm，无网络依赖）
  // flatMap 时带上分类 category（WEAPONS 是 WeaponCategory 数组，武器对象本身无 category 字段）
  let dfcWeapons = [];
  try {
    const dfc = await import('delta-force-core');
    dfcWeapons = dfc.WEAPONS.flatMap((g) => (g.weapons ?? []).map((w) => ({ ...w, category: g.category })));
    console.log(`  [OK] delta-force-core 武器 ${dfcWeapons.length} 条`);
  } catch (e) {
    console.warn(`  [WARN] delta-force-core 不可用，跳过补充源: ${e.message}`);
  }

  // dfc 命名与官方不一致的别名映射（dfc 名 -> dfd 官方名），用于去重合并
  const DFC_ALIAS = {
    'QBZ-95-1突击步枪': 'QBZ95-1突击步枪',
    'AS Val「巨浪」突击步枪': 'AS Val突击步枪',
    'SR-3M冲锋枪': 'SR-3M紧凑突击步枪',
    'MP7冲锋枪': 'MP7',
    'M1014半自动霰弹枪': 'M1014霰弹枪',
    'S12K连发霰弹枪': 'S12K霰弹枪',
    'M14战斗射手步枪': 'M14射手步枪',
    'AWM重型狙击步枪': 'AWM狙击步枪',
    'QSZ92G手枪': 'QSZ92G',
    '.357左轮手枪': '.357左轮',
    '93R手枪': '93R',
    'G17手枪': 'G17',
    'G18手枪': 'G18',
  };

  // ---- 2. 构建武器表 ----
  // DFD 为主（面板全 + 官方图），dfc 按别名映射去重后补缺
  const weapons = [];
  const seenNames = new Set();
  // id 唯一性防护：dfc 武器统一改用官方 weapon_id 后，需确保不与 dfd 冲突（主键冲突会导致整批写入失败）
  const seenIds = new Set();

  for (const g of dfdWeapons) {
    const gd = g.gunDetail ?? {};
    const panel = {
      meatHarm: gd.meatHarm, armorHarm: gd.armorHarm, fireRate: gd.fireSpeed,
      effectiveRange: gd.shootDistance, recoil: gd.recoil, control: gd.control,
      stability: gd.stable, hipFire: gd.hipShot, muzzleVelocity: gd.muzzleVelocity,
      magSize: gd.capacity, fireModes: (gd.fireMode ?? '').split(',').filter(Boolean),
      soundRadius: gd.soundDistance,
    };
    weapons.push({
      id: String(g.objectID),
      name: g.objectName,
      category: g.secondClassCN,
      caliber: normalizeCaliber(gd.caliber),
      image: g.pic ?? '',
      // 候选图 URL 列表（下载时按顺序尝试，成功即止）
      imageUrls: [g.pic ?? ''].filter(Boolean),
      panel,
      // 主源槽位保留原始编号（含字典未登记项，前端回退为「槽位 N」），仅去重
      slots: normalizeSlots(gd.accessory, false),
      source: 'dfd',
    });
    seenNames.add(g.objectName);
    seenIds.add(String(g.objectID));
  }
  // dfc 分类名与官方（dfd）不一致的归一映射
  const DFC_CATEGORY_MAP = { 突击步枪: '步枪' };

  for (const w of dfcWeapons) {
    const officialName = DFC_ALIAS[w.name] ?? w.name;
    if (seenNames.has(officialName)) continue; // dfd 已有（含别名匹配），不重复入库
    // dfc 字段映射（与 dfd 重叠武器数值交叉验证）：
    // dfc.control == dfd.recoil（后坐力），dfc.handling == dfd.control（控制力）
    // 图片候选（按优先级）：官方 playerhub 图（tierlist weapon_id 匹配）→ dfc 图床 → jsDelivr 镜像
    const dfcImg = w.image ?? '';
    const dfcImgMirror = dfcImg.replace(
      /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.*)$/,
      'https://cdn.jsdelivr.net/gh/$1/$2@$3/$4'
    );
    const normKey = NAME_ALIAS[normalizeName(w.name)] ?? normalizeName(w.name);
    const tierWeapon = TIER_BY_NAME.get(normKey);
    // id 统一为官方 weapon_id（与 dfd 武器同一编码体系，图片/详情链接口径一致）；未匹配时回退 dfc 自带 id
    const officialId = tierWeapon ? String(tierWeapon.weapon_id) : '';
    const weaponId = officialId || String(w.id);
    if (!officialId) console.warn(`  [WARN] ${w.name} 未匹配到官方 weapon_id，图链降级为 dfc 源`);
    if (seenIds.has(weaponId)) {
      console.warn(`  [WARN] ${w.name} 的 id ${weaponId} 与已入库武器重复，跳过`);
      continue;
    }
    const tierImg = officialId ? `https://playerhub.df.qq.com/playerhub/60004/object/${officialId}.png` : '';
    // 口径以官方 tier 为准（dfc 存在 K437/KC17/MDR/MK4 口径与游戏不符）；官方口径为空时（如复合弓）回退 dfc
    const caliber = normalizeCaliber(tierWeapon?.caliber || w.caliber);
    weapons.push({
      id: weaponId,
      name: w.name,
      category: DFC_CATEGORY_MAP[w.category] ?? w.category ?? '未知',
      caliber,
      image: tierImg || dfcImg,
      imageUrls: [...new Set([tierImg, dfcImg, dfcImgMirror])].filter(Boolean),
      panel: {
        meatHarm: w.baseDamage, armorHarm: w.armorDamage, fireRate: w.fireRate,
        effectiveRange: w.effectiveRange, recoil: w.control, control: w.handling,
        stability: w.aimStability, hipFire: w.hipFireAccuracy,
        muzzleVelocity: w.muzzleVelocity, magSize: w.magazineCapacity,
        fireModes: w.fireModes ?? [], soundRadius: w.soundRadius,
      },
      // dfc 本身无槽位字段，改用 tierlist 的 sockets（同一套 slotID，仅保留字典已登记项）
      slots: normalizeSlots(tierWeapon?.sockets, true),
      source: 'dfc',
    });
    seenNames.add(w.name);
    seenNames.add(officialName);
    seenIds.add(weaponId);
  }

  // ---- 2.5 tierlist 武器兜底补充 ----
  // S12 起官方 DFD 源（47 把）与 dfc 源（0.8.0）更新滞后，新枪（如 AN94）只出现在 tierlist weapons.json；
  // 该源字段（flesh_damage / panel_attributes / ammo_item_ids）与前端面板模型可直接对应，故作为第三补充源
  const TIER_CATEGORY = {
    assaultRifle: '步枪',
    submachineGun: '冲锋枪',
    lightMachineGun: '轻机枪',
    marksmanRifle: '精确射手步枪',
    sniperRifle: '狙击步枪',
    pistol: '手枪',
    specialWeapon: '特殊武器',
  };
  /** 按 weapon_id 去重（同一武器在 tier 表存在多条品阶记录） */
  const tierById = new Map();
  for (const w of tierWeapons) {
    const id = String(w.weapon_id);
    if (!tierById.has(id)) tierById.set(id, w);
  }
  for (const [id, w] of tierById) {
    if (seenIds.has(id)) continue;
    const pa = w.panel_attributes ?? {};
    const tierImg = `https://playerhub.df.qq.com/playerhub/60004/object/${id}.png`;
    weapons.push({
      id,
      name: w.name,
      category: TIER_CATEGORY[w.category_id] ?? w.category ?? '未知',
      caliber: normalizeCaliber(w.caliber),
      image: tierImg,
      imageUrls: [tierImg],
      panel: {
        meatHarm: w.flesh_damage, armorHarm: w.armor_damage, fireRate: w.rpm,
        effectiveRange: w.valid_range_m, recoil: pa.recoil_control, control: pa.handling,
        stability: pa.stability, hipFire: pa.waist_accuracy,
        muzzleVelocity: w.muzzle_velocity_mps, magSize: w.clip_capacity,
        fireModes: w.fire_modes ?? [], soundRadius: w.acoustics?.shot_distance_m,
      },
      // 同 dfc：用本记录的 sockets 补槽位，未登记编号不入库
      slots: normalizeSlots(w.sockets, true),
      source: 'tierlist',
    });
    seenIds.add(id);
    seenNames.add(w.name);
    console.log(`  [补齐] ${w.name}（tierlist 源，官方源与 dfc 均未收录）`);
  }

  // ---- 3. 构建弹药表 + 弹药↔武器关联 ----
  const ammoById = new Map(tierAmmo.map((a) => [String(a.ammo_item_id), a]));
  const ammoRows = [];
  for (const [id, a] of ammoById) {
    // 口径同样走归一化，保证与武器口径在同一套用词下比对
    const caliber = normalizeCaliber(a.caliber) || (a.name.includes('箭矢') ? '复合弓' : '未知');
    ammoRows.push({
      id,
      name: a.name,
      caliber,
      tier: TIER_BY_RARITY[a.rarity] ?? null,
      rarity: a.rarity,
      pen_level: a.penetration_level,
      dmg_ratio: a.flesh_damage_multiplier,
      armor_ratio: a.armor_damage_multiplier,
      matrix: a.penetration_matrix ?? {},
      // 命中特效（燃烧 / 延迟爆裂等），无特效为空对象，供前端生成「特点」摘要
      effects: a.on_hit_effects ?? {},
      season_limited: a.is_season_limited ? 1 : 0,
      // 源数据备注：限定弹标注赛季（如「S11赛季限定子弹」），特殊弹标注机制（如「叠层触发爆炸」）
      note: a.season_note ?? '',
    });
  }

  // 口径 -> 弹药 id 索引
  const ammoIdsByCaliber = new Map();
  for (const a of ammoRows) {
    if (!a.caliber || a.caliber === '未知') continue;
    if (!ammoIdsByCaliber.has(a.caliber)) ammoIdsByCaliber.set(a.caliber, []);
    ammoIdsByCaliber.get(a.caliber).push(a.id);
  }

  const ammoWeapons = [];
  const linked = new Set();
  // 关联有效性校验：官方名单可能引用弹药源尚未收录的新弹种（如霰弹 37250400005），
  // 这类「幽灵 id」写入会形成孤儿关联（前端 join 不到、meta 计数虚高），此处直接丢弃并告警
  const weaponIdSet = new Set(weapons.map((w) => w.id));
  const droppedLinks = [];
  /** 写入一条关联（去重：官方关联与口径补齐会重叠；无效 id 丢弃） */
  const pushLink = (ammoId, weaponId) => {
    if (!ammoById.has(ammoId) || !weaponIdSet.has(weaponId)) {
      droppedLinks.push({ ammoId, weaponId });
      return;
    }
    const key = `${ammoId}|${weaponId}`;
    if (linked.has(key)) return;
    linked.add(key);
    ammoWeapons.push({ ammo_id: ammoId, weapon_id: weaponId });
  };

  for (const w of weapons) {
    const g = dfdWeapons.find((x) => String(x.objectID) === w.id);
    // 1) 官方 gunDetail.ammo 关联（权威，但官方列表常只覆盖部分弹种）
    for (const a of g?.gunDetail?.ammo ?? []) {
      pushLink(String(a.objectID), w.id);
    }
    // 2) tierlist 记录的弹种清单（含官方源未覆盖的新枪，如 S12 的 AN94）
    for (const ammoId of tierById.get(w.id)?.ammo_item_ids ?? []) {
      pushLink(String(ammoId), w.id);
    }
    // 3) 口径补齐：游戏内弹种由口径决定，两家源的口径命名已归一化
    for (const ammoId of ammoIdsByCaliber.get(w.caliber) ?? []) {
      pushLink(ammoId, w.id);
    }
  }

  if (droppedLinks.length) {
    const detail = droppedLinks.map((d) => `${d.ammoId}->${d.weaponId}`).join(', ');
    console.warn(`  [WARN] 丢弃 ${droppedLinks.length} 条无效弹药关联（弹药源未收录或武器不存在）: ${detail}`);
  }

  // ---- 4. 阈值校验（PRD 9：低于阈值终止不写入）----
  const checks = [
    ['ammo', ammoRows.length, 100],
    ['weapons', weapons.length, 45],
    ['ammo_weapons 关联', ammoWeapons.length, 400],
  ];
  let failed = false;
  for (const [label, n, min] of checks) {
    const ok = n >= min;
    console.log(`  [${ok ? 'OK' : 'FAIL'}] ${label}: ${n} (阈值 ${min})`);
    if (!ok) failed = true;
  }
  if (failed) throw new Error('数据量低于阈值，终止写入');

  // ---- 4.5 版本溯源与变化检测（须在删库前读取旧 meta）----
  const { datasetVersion, datasetSyncedAt, season } = resolveDataset(provenance);
  if (!SEASON_BY_DATASET[datasetVersion]) {
    console.warn(`  [WARN] 未登记的数据集版本 ${datasetVersion}，请在 SEASON_BY_DATASET 补映射，否则赛季标签为「未知」`);
  }
  const ammoFp = ammoFingerprint(ammoRows);
  const nextCounts = { ammo: ammoRows.length, weapons: weapons.length, links: ammoWeapons.length };

  /** 旧库版本快照（读取失败不影响写入，仅跳过变化检测） */
  const prevMeta = {};
  let prevDb;
  try {
    if (fs.existsSync(DB_PATH)) {
      prevDb = new Database(DB_PATH, { readonly: true });
      for (const r of prevDb.prepare('SELECT key, value FROM meta').all()) prevMeta[r.key] = r.value;
    }
  } catch (e) {
    console.warn(`  [WARN] 旧库版本读取失败，跳过变化检测: ${e.message}`);
  } finally {
    // 异常路径也必须释放连接：Windows 下残留句柄会导致随后的删库失败
    try {
      prevDb?.close();
    } catch {
      // 关闭失败不影响后续就地重建
    }
  }
  if (prevMeta.datasetVersion && prevMeta.datasetVersion !== datasetVersion) {
    console.warn(`  [WARN] 数据集版本变化: ${prevMeta.datasetVersion} -> ${datasetVersion}，请复核赛季文案`);
  }
  if (prevMeta.ammoFingerprint && prevMeta.ammoFingerprint !== ammoFp) {
    console.warn(`  [WARN] 弹药数据指纹变化: ${prevMeta.ammoFingerprint} -> ${ammoFp}，弹种或穿透矩阵有改动，建议复核`);
  }
  try {
    const prevCounts = prevMeta.counts ? JSON.parse(prevMeta.counts) : null;
    if (prevCounts) {
      const changed = ['ammo', 'weapons', 'links'].filter((k) => prevCounts[k] !== nextCounts[k]);
      if (changed.length) {
        console.warn(`  [WARN] 收录数量变化: ${changed.map((k) => `${k} ${prevCounts[k]} -> ${nextCounts[k]}`).join(' | ')}`);
      }
    }
  } catch {
    console.warn('  [WARN] 旧库 counts 解析失败，跳过数量比对');
  }

  // 榜单热门但本站未收录的武器（如上游新枪尚未进入主源）只提示、不落库，避免热门 id 悬空
  const hotMissing = [...hotIds].filter((id) => !weaponIdSet.has(id));
  if (hotMissing.length) {
    console.warn(`  [WARN] ${hotMissing.length} 把榜单热门武器未收录，已忽略: ${hotMissing.join(', ')}`);
  }

  // 武器分级表校验：id 必须能对上入库武器、等级必须为 1-4。
  // 分级属于社区口径的附加标注（写错只会错标 / 漏标），因此只告警不阻塞同步，
  // 但必须提示出来——上游改 id 或枪名下架时，映射表会静默失效。
  const gradeIds = Object.keys(GRADE_BY_ID);
  const unknownGradeIds = gradeIds.filter((id) => !weaponIdSet.has(id));
  const invalidGradeIds = gradeIds.filter((id) => {
    const grade = Number(GRADE_BY_ID[id]);
    return !(Number.isInteger(grade) && grade >= 1 && grade <= 4);
  });
  if (unknownGradeIds.length) {
    console.warn(`  [WARN] 分级表有 ${unknownGradeIds.length} 个 id 未收录，已忽略: ${unknownGradeIds.join(', ')}`);
  }
  if (invalidGradeIds.length) {
    console.warn(`  [WARN] 分级表有 ${invalidGradeIds.length} 个等级不合法（应为 1-4）: ${invalidGradeIds.join(', ')}`);
  }
  const gradedCount = gradeIds.filter((id) => weaponIdSet.has(id) && resolveGrade(id) > 0).length;
  console.log(`  [OK] 武器分级已标注 ${gradedCount} / ${weapons.length} 把（未登记项不展示徽标）`);

  // ---- 5. 写入 SQLite（全量重建，先写临时库再原子替换）----
  // 旧实现先 unlink 主库再重建：写入中途异常（进程被杀 / IO 报错）会让磁盘上只剩半成品库，
  // 下一次 build 会按空库静默生成空站。现在全部写入 delta.db.tmp，收尾时原子 rename 覆盖主库，
  // 任何中途失败都不影响主库里上一版的完好快照。
  for (const suffix of ['', '-wal', '-shm']) {
    const side = `${DB_TMP}${suffix}`;
    if (fs.existsSync(side)) fs.unlinkSync(side);
  }
  const db = new Database(DB_TMP);
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE ammo (
      id TEXT PRIMARY KEY, name TEXT, caliber TEXT,
      tier INTEGER, rarity TEXT, pen_level INTEGER,
      dmg_ratio REAL, armor_ratio REAL,
      matrix TEXT, effects TEXT, season_limited INTEGER, note TEXT, updated_at TEXT
    );
    CREATE TABLE weapons (
      id TEXT PRIMARY KEY, name TEXT, category TEXT, caliber TEXT,
      image TEXT, is_hot INTEGER DEFAULT 0, grade INTEGER DEFAULT 0,
      panel TEXT, slots TEXT, source TEXT, updated_at TEXT
    );
    CREATE TABLE ammo_weapons (
      ammo_id TEXT, weapon_id TEXT,
      PRIMARY KEY (ammo_id, weapon_id)
    );
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE INDEX idx_ammo_caliber ON ammo(caliber);
    CREATE INDEX idx_weapons_category ON weapons(category);
    CREATE INDEX idx_aw_weapon ON ammo_weapons(weapon_id);
  `);

  const now = new Date().toISOString();
  const insAmmo = db.prepare(`INSERT INTO ammo VALUES (@id,@name,@caliber,@tier,@rarity,@pen_level,@dmg_ratio,@armor_ratio,@matrix,@effects,@season_limited,@note,@updated_at)`);
  const insWeapon = db.prepare(`INSERT INTO weapons VALUES (@id,@name,@category,@caliber,@image,@is_hot,@grade,@panel,@slots,@source,@updated_at)`);
  const insAW = db.prepare(`INSERT OR IGNORE INTO ammo_weapons VALUES (@ammo_id,@weapon_id)`);

  db.transaction(() => {
    for (const a of ammoRows) insAmmo.run({ ...a, matrix: JSON.stringify(a.matrix), effects: JSON.stringify(a.effects), updated_at: now });
    for (const w of weapons) insWeapon.run({ ...w, is_hot: hotIds.has(w.id) ? 1 : 0, grade: resolveGrade(w.id), panel: JSON.stringify(w.panel), slots: JSON.stringify(w.slots), updated_at: now });
    for (const r of ammoWeapons) insAW.run(r);
    const meta = {
      generatedAt: now,
      // 赛季标签由数据集版本映射得出，避免手写常量与上游脱节
      season,
      // 上游 provenance 的 dataset_version / synced_at，用于核对本站数据是否落后
      datasetVersion,
      datasetSyncedAt,
      // 弹药关键字段指纹（id + 穿透等级 + 穿透矩阵），跨次同步变化检测用
      ammoFingerprint: ammoFp,
      // 热门角标判定依据：前端据此标注「哪个场景 / 什么口径」，避免写死文案
      hotScenario: HOT_SCENARIO,
      hotRule: `任一距离档 ${HOT_TIERS.join('/')}`,
      hotCount: String(hotIds.size),
      // 武器社区分级的覆盖数：页面据此说明「部分枪械未定级」，避免用户以为漏收录
      gradeCount: String(gradedCount),
      sources: JSON.stringify(Object.values(SOURCES).concat(DFC_VERSION)),
      counts: JSON.stringify(nextCounts),
    };
    for (const [k, v] of Object.entries(meta)) {
      db.prepare('INSERT INTO meta VALUES (?,?)').run(k, v);
    }
  })();

  // ---- 5.5 图片本地化（红线：不热链官方图床）----
  const IMG_DIR = path.join(ROOT, 'public', 'img', 'weapons');
  fs.mkdirSync(IMG_DIR, { recursive: true });
  let imgOk = 0, imgSkip = 0, imgFail = 0;
  // 抓取清单：记录每张图的落库时间，让「上游换图后本地永不更新」变得可见；
  // 加 --refresh-images 参数可强制重下全部武器图
  const IMG_MANIFEST = path.join(ROOT, 'tmp', 'img-manifest.json');
  const refreshImages = process.argv.includes('--refresh-images');
  const IMG_STALE_DAYS = 90;
  let imgManifest = {};
  try { imgManifest = JSON.parse(fs.readFileSync(IMG_MANIFEST, 'utf-8')); } catch { /* 首次运行清单为空 */ }
  const nowIso = new Date().toISOString();
  for (const w of weapons) {
    // 候选 URL 按顺序尝试（如 dfc：raw.githubusercontent 失败自动走 jsDelivr 镜像）
    const urls = (w.imageUrls ?? []).filter((u) => /^https?:/.test(u));
    if (!urls.length) continue;
    const local = `/img/weapons/${w.id}.png`;
    const file = path.join(ROOT, 'public', 'img', 'weapons', `${w.id}.png`);
    let ok = false;
    if (!refreshImages && fs.existsSync(file) && fs.statSync(file).size > 0) {
      imgSkip++;
      ok = true;
      // 历史遗留文件没有清单记录：以本次同步时间为起点建立基线
      if (!imgManifest[w.id]) imgManifest[w.id] = nowIso;
    }
    else {
      for (const url of urls) {
        try {
          const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const buf = Buffer.from(await res.arrayBuffer());
          if (!buf.length) throw new Error('空文件');
          if (!isImageBuffer(buf)) throw new Error(`响应不是有效图片（${res.headers.get('content-type') ?? '未知类型'}）`);
          fs.writeFileSync(file, buf);
          imgManifest[w.id] = nowIso;
          imgOk++;
          ok = true;
          break;
        } catch (e) {
          console.warn(`  [WARN] 图片下载失败 ${w.name} <- ${url}: ${e.message}`);
        }
      }
      if (!ok) imgFail++;
    }
    // 仅在本地文件可用时改写为本地路径；失败置空，页面走占位图（禁止出现 404 死链）
    w.image = ok ? local : '';
  }
  const updImg = db.prepare('UPDATE weapons SET image = ? WHERE id = ?');
  db.transaction(() => {
    for (const w of weapons) updImg.run(w.image, w.id);
  })();
  console.log(`  图片: 新下载 ${imgOk} | 已存在 ${imgSkip} | 失败 ${imgFail}${refreshImages ? '（强制刷新）' : ''}`);
  // 长期未刷新的旧图给出提示：上游换图后本地不会自动更新，需要人工跑 --refresh-images
  const staleImages = Object.entries(imgManifest).filter(
    ([, fetchedAt]) => (Date.now() - new Date(fetchedAt).getTime()) / 86400000 > IMG_STALE_DAYS
  );
  if (staleImages.length) {
    console.warn(`  [WARN] ${staleImages.length} 张武器图已超过 ${IMG_STALE_DAYS} 天未刷新，如需更新请运行: node scripts/sync.mjs --refresh-images`);
  }
  try {
    fs.writeFileSync(IMG_MANIFEST, JSON.stringify(imgManifest));
  } catch (e) {
    console.warn(`  [WARN] 图片清单写入失败（不影响数据）: ${e.message}`);
  }

  // 清理孤儿图：武器 id 变更或来源调整后，旧文件名会一直留在 public/img/weapons
  // 仅在阈值校验通过（weapons 数量可信）后执行，且只删除纯数字命名的自动产物
  const validImageFiles = new Set(weapons.filter((w) => w.image).map((w) => `${w.id}.png`));
  let imgRemoved = 0;
  for (const name of fs.readdirSync(IMG_DIR)) {
    if (!/^\d+\.png$/.test(name) || validImageFiles.has(name)) continue;
    fs.unlinkSync(path.join(IMG_DIR, name));
    imgRemoved++;
  }
  if (imgRemoved) console.log(`  清理孤儿图: ${imgRemoved} 张`);

  // ---- 5.6 弹药口径图标本地化（playerhub 官方贴图，按口径区分）----
  // 数据源 ammo.json 无图标字段，图标按口径从 playerhub 拉取，本地化避免热链
  // 口径 -> 文件名映射与前端共用 constants/caliber-icons.json
  const AMMO_IMG_DIR = path.join(ROOT, 'public', 'img', 'ammo');
  fs.mkdirSync(AMMO_IMG_DIR, { recursive: true });
  let ammoImgOk = 0, ammoImgSkip = 0, ammoImgFail = 0;
  for (const [caliber, file] of Object.entries(CALIBER_ICON_FILES)) {
    const dest = path.join(AMMO_IMG_DIR, `${file}.png`);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) { ammoImgSkip++; continue; }
    try {
      const res = await fetch(`https://playerhub.df.qq.com/playerhub/60004/object/gun/ammo/${file}.png`, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (!isImageBuffer(buf)) throw new Error('响应不是有效图片');
      fs.writeFileSync(dest, buf);
      ammoImgOk++;
    } catch (e) {
      ammoImgFail++;
      console.warn(`  [WARN] 弹药图标下载失败 ${caliber}: ${e.message}`);
    }
  }
  console.log(`  弹药图标: 新下载 ${ammoImgOk} | 已存在 ${ammoImgSkip} | 失败 ${ammoImgFail}`);

  // ---- 5.7 生成搜索索引（前端内存检索用）----
  const PUBLIC_DIR = path.join(ROOT, 'public');
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });
  const searchIndex = {
    ammo: ammoRows.map((a) => ({ type: 'ammo', id: a.id, name: a.name, caliber: a.caliber, pen: a.pen_level, tier: a.tier })),
    weapons: weapons.map((w) => {
      const alias = WEAPON_ALIASES[w.name] ?? [];
      return {
        type: 'weapon', id: w.id, name: w.name, caliber: w.caliber, category: w.category,
        // 无别名时不写字段，索引体积与前端 normalize 的判空都更简单
        ...(alias.length ? { alias } : {}),
      };
    }),
  };
  fs.writeFileSync(path.join(PUBLIC_DIR, 'search-index.json'), JSON.stringify(searchIndex));
  console.log(`  搜索索引: ${searchIndex.ammo.length + searchIndex.weapons.length} 条`);
  // 别名以官方枪名为键：上游改名后条目会静默失效，必须告警提醒维护别名表
  const indexedNames = new Set(weapons.map((w) => w.name));
  const orphanAliasKeys = Object.keys(WEAPON_ALIASES).filter((name) => !indexedNames.has(name));
  if (orphanAliasKeys.length) {
    console.warn(`  [WARN] 别名表存在未匹配的官方枪名: ${orphanAliasKeys.join('、')}`);
  }

  // ---- 6. 汇总 ----
  const caliberDist = {};
  for (const a of ammoRows) caliberDist[a.caliber] = (caliberDist[a.caliber] ?? 0) + 1;
  console.log('== sync 完成 ==');
  console.log(`  数据版本: ${season} · ${datasetVersion}（上游同步于 ${datasetSyncedAt || '未知'}）`);
  console.log(`  弹药: ${ammoRows.length} 条 | 武器: ${weapons.length} 条 | 关联: ${ammoWeapons.length} 条`);
  console.log(`  口径分布:`, caliberDist);
  console.log(`  输出: ${DB_PATH}`);
  // WAL 模式下必须先把 -wal 合并进临时库主文件：rename 前不 checkpoint，
  // 改动会留在 delta.db.tmp-wal 里，rename 后丢失
  const ckpt = db.pragma('wal_checkpoint(TRUNCATE)');
  console.log(`  WAL 合并: ${JSON.stringify(ckpt)}`);
  db.close();

  // 原子替换主库：失败（Windows 下主库被 dev 服务器等进程占用）时主库仍是上一版完好快照，
  // 新数据保留在临时库里，处理完占用后重跑即可
  try {
    fs.renameSync(DB_TMP, DB_PATH);
  } catch (e) {
    console.error(`  [FATAL] 无法覆盖主库（${e.message}），新快照已生成于 ${DB_TMP}，数据未丢失`);
    console.error('  请关闭占用 data/delta.db 的进程（如 dev 服务器 / 其他 sync 实例）后重跑 sync。');
    process.exit(1);
  }
  // 旧主库遗留的 WAL / SHM 与新库内容无关，必须清掉，否则 SQLite 会把旧页带回新库
  for (const suffix of ['-wal', '-shm']) {
    const side = `${DB_PATH}${suffix}`;
    if (fs.existsSync(side)) fs.unlinkSync(side);
  }
}

main().catch((e) => {
  console.error('== sync 失败 ==', e.message);
  process.exit(1);
});
