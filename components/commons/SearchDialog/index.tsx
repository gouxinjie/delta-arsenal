/**
 * @component SearchDialog
 * @description 全局搜索弹窗（命令面板式）：模糊匹配武器 / 弹药 / 改枪码 / 口径 / 武器别名 / 方案标签，
 *              ↑↓ 选择、Enter 直达、Esc 关闭、Ctrl/⌘ + K 唤起；
 *              结果按武器 / 弹药 / 改枪码分组（各有展示配额，避免某一类占满名额）并高亮命中片段，
 *              别名命中仍展示官方枪名（如「维克托」→ Vector冲锋枪），空态给数据驱动的热门口径快捷入口；
 *              静态索引从 /search-index.json 懒加载，改枪码走 /api/builds/search-index 实时读取运行时库，
 *              带加载骨架 / 失败重试状态；改枪码接口失败时保留弹药与武器结果，不拖垮整个弹窗
 * @author gouxinjie
 * @created 2026-11-23
 * @updated 2026-12-03（接入改枪码搜索；同页锚点走原生 hash 以触发抽屉深链）
 */
'use client';

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useRouter } from 'next/navigation';
import { IconCross, IconSearch } from '@/components/commons/icons';
import { buildScenarioLabel } from '@/constants/build-code';
import { tierColor } from '@/constants/game';
import { formatPriceWan } from '@/lib/format';
import { weaponDrawerHref } from '@/lib/weapon-link';
import { useOverlay } from '@/hooks/useOverlay';
import { startRouteProgress } from '@/hooks/useRouteProgress';

/** 搜索索引条目（武器 / 弹药由 sync 生成，改枪码由运行时接口下发） */
interface SearchItem {
  /** 类型：弹药、武器或改枪码 */
  type: 'ammo' | 'weapon' | 'build';
  /** 唯一标识 */
  id: string;
  /** 名称（改枪码为方案名） */
  name: string;
  /** 口径（改枪码没有口径） */
  caliber?: string;
  /** 穿透等级（仅弹药） */
  pen?: number;
  /** 品阶（仅弹药） */
  tier?: number | null;
  /** 类别（仅武器） */
  category?: string;
  /** 别名（仅武器）：玩家口语 / 英文原名，来自 constants/weapon-aliases.json */
  alias?: string[];
  /** 关联武器名（仅改枪码） */
  weaponName?: string;
  /** 适用场景标识（仅改枪码） */
  scenario?: string;
  /** 适用场景中文名（仅改枪码，用于展示与中文关键词匹配） */
  scenarioLabel?: string;
  /** 改装总价（仅改枪码），null 表示未标注 */
  price?: number | null;
  /** 玩法标签（仅改枪码） */
  tags?: string[];
  /** 是否站内推荐（仅改枪码） */
  featured?: boolean;
}

/** 命中字段：决定高亮哪一列，别名与类别命中时名称本身并不含关键词 */
type HitKind =
  | 'name'
  | 'alias'
  | 'caliber'
  | 'category'
  | 'weapon'
  | 'tag'
  | 'scenario';

/** 带命中信息的搜索结果（分组、键盘遍历、渲染都以它为单位） */
interface Hit {
  /** 索引条目 */
  item: SearchItem;
  /** 得分，越小越靠前 */
  score: number;
  /** 命中字段 */
  kind: HitKind;
}

/** 索引加载状态 */
type LoadStatus = 'idle' | 'loading' | 'ready' | 'error';

/** 搜索结果条数上限：超出后用户应细化关键词，页脚会提示真实匹配总数 */
const MAX_RESULTS = 12;

/**
 * 单一类型的展示配额：口径这类「武器、弹药和改枪码都会命中」的关键词，
 * 只按分数排序会让数量多的一类占满全部名额（实测搜 7.62 时 12 条全是武器、弹药不可见）；
 * 三类并存时每类先给 4 条，名额没用满再按分数补齐
 */
const GROUP_QUOTA = 4;

/** 空态展示的热门口径条数 */
const MAX_SUGGESTIONS = 6;


/**
 * 结果条目唯一键（武器与弹药的 id 分属不同命名空间，必须带类型前缀）
 * @param item - 索引条目
 * @returns 形如 weapon:18010000001 的键
 */
function keyOf(item: Pick<SearchItem, 'type' | 'id'>): string {
  return `${item.type}:${item.id}`;
}

/**
 * 结果条目 -> 详情地址（跳转与预取共用，避免两处拼接规则漂移）
 * @param item - 索引条目
 * @returns 武器走图鉴详情，改枪码走方案详情，弹药带 id 定位到弹药库
 */
function hrefOf(item: SearchItem): string {
  if (item.type === 'weapon') return weaponDrawerHref(item.id);
  if (item.type === 'build') return `/builds/${encodeURIComponent(item.id)}`;
  return `/ammo?ammo=${encodeURIComponent(item.id)}`;
}

/**
 * 弹药穿透色：穿 6 起为专属弹（与弹药库 / 矩阵页判定口径一致），统一取危险色
 * @param pen - 穿透等级
 * @param tier - 品阶 1-5，null 表示专属弹
 * @returns CSS 颜色值
 */
function penTone(pen: number | undefined, tier: number | null | undefined): string {
  return (pen ?? 0) >= 6 ? 'var(--danger)' : tierColor(tier);
}

/**
 * 高亮名称中首个命中的关键词片段
 * @param text - 原始名称
 * @param keyword - 已转小写的关键词
 * @returns 命中片段包在 <mark> 中的节点；无命中时返回原文本
 */
function highlight(text: string, keyword: string): ReactNode {
  if (!keyword) return text;
  const at = text.toLowerCase().indexOf(keyword);
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark className="bg-transparent font-semibold text-accent">{text.slice(at, at + keyword.length)}</mark>
      {text.slice(at + keyword.length)}
    </>
  );
}

/**
 * 解析 /search-index.json，缺字段的脏数据直接丢弃（索引由本地脚本生成，仍需防御）
 * @description caliber 必须校验：搜索匹配时会对它调用 toLowerCase，缺失会让整个弹窗抛错
 * @param raw - fetch 拿到的原始 JSON
 * @returns 扁平化的索引条目数组
 */
function normalizeIndex(raw: unknown): SearchItem[] {
  if (!raw || typeof raw !== 'object') return [];
  const { ammo, weapons } = raw as { ammo?: unknown; weapons?: unknown };

  /**
   * 解析单类条目：必需字段缺失直接丢弃，可选字段逐个校验后透传
   * @param list - 原始数组
   * @param type - 期望的类型（与所在数组一致才收）
   * @returns 规范化后的条目
   */
  const pick = (list: unknown, type: 'weapon' | 'ammo'): SearchItem[] => {
    if (!Array.isArray(list)) return [];
    return list.flatMap((entry) => {
      if (!entry || typeof entry !== 'object') return [];
      const item = entry as Partial<SearchItem>;
      if (
        item.type !== type ||
        typeof item.id !== 'string' ||
        typeof item.name !== 'string' ||
        typeof item.caliber !== 'string'
      ) {
        return [];
      }
      const alias = Array.isArray(item.alias)
        ? item.alias.filter((text): text is string => typeof text === 'string' && text.trim() !== '')
        : [];
      return [
        {
          type,
          id: item.id,
          name: item.name,
          caliber: item.caliber,
          ...(typeof item.pen === 'number' ? { pen: item.pen } : {}),
          ...(typeof item.tier === 'number' || item.tier === null ? { tier: item.tier } : {}),
          ...(typeof item.category === 'string' ? { category: item.category } : {}),
          ...(alias.length ? { alias } : {}),
        },
      ];
    });
  };
  return [...pick(weapons, 'weapon'), ...pick(ammo, 'ammo')];
}

/**
 * 解析 /api/builds/search-index 的响应
 * @param raw - fetch 拿到的原始 JSON
 * @returns 改枪码索引条目；接口失败或结构不符时返回空数组（由调用方决定是否降级）
 */
function normalizeBuildIndex(raw: unknown): SearchItem[] {
  if (!raw || typeof raw !== 'object') return [];
  const { success, data } = raw as { success?: unknown; data?: { builds?: unknown } };
  if (success !== true || !data || !Array.isArray(data.builds)) return [];

  return data.builds.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    // 接口字段是 title（方案名），与静态索引的 name 归一后才能进入同一套匹配逻辑
    const item = entry as Partial<SearchItem> & { title?: unknown };
    if (typeof item.id !== 'string' || typeof item.title !== 'string' || !item.title.trim()) {
      return [];
    }
    const tags = Array.isArray(item.tags)
      ? item.tags.filter((tag): tag is string => typeof tag === 'string' && tag.trim() !== '')
      : [];
    return [
      {
        type: 'build' as const,
        id: item.id,
        name: item.title,
        ...(typeof item.weaponName === 'string' && item.weaponName ? { weaponName: item.weaponName } : {}),
        ...(typeof item.scenario === 'string' && item.scenario ? { scenario: item.scenario } : {}),
        ...(typeof item.scenarioLabel === 'string' && item.scenarioLabel
          ? { scenarioLabel: item.scenarioLabel }
          : {}),
        ...(typeof item.price === 'number' || item.price === null ? { price: item.price } : {}),
        ...(tags.length ? { tags } : {}),
        ...(item.featured === true ? { featured: true } : {}),
      },
    ];
  });
}

/**
 * 按类型配额截取结果：先给每类最多 GROUP_QUOTA 条，名额没用满再按分数补齐
 * @description 两层遍历都按分数升序遍历，因此同一分组内的相对顺序仍是「分数优先」
 * @param scored - 已按得分升序排好的命中项
 * @returns 不超过 MAX_RESULTS 条的展示列表
 */
function limitByGroup(scored: Hit[]): Hit[] {
  const picked: Hit[] = [];
  const used = new Map<SearchItem['type'], number>();
  for (const hit of scored) {
    if (picked.length >= MAX_RESULTS) return picked;
    const count = used.get(hit.item.type) ?? 0;
    if (count >= GROUP_QUOTA) continue;
    used.set(hit.item.type, count + 1);
    picked.push(hit);
  }
  if (picked.length >= MAX_RESULTS) return picked;
  // 某一类命中不足配额时把剩余名额还给其他类，单类检索不会被压到 4 条
  const taken = new Set(picked.map((hit) => keyOf(hit.item)));
  for (const hit of scored) {
    if (picked.length >= MAX_RESULTS) break;
    if (taken.has(keyOf(hit.item))) continue;
    picked.push(hit);
  }
  return picked;
}

export default function SearchDialog() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [items, setItems] = useState<SearchItem[]>([]);
  const [status, setStatus] = useState<LoadStatus>('idle');
  /** 键盘选中的结果下标（与渲染顺序一致：先武器后弹药） */
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  /** 选项节点引用：键盘移动后把选中行滚进可视区 */
  const optionRefs = useRef<(HTMLDivElement | null)[]>([]);
  /** 结果滚动容器：换关键词时把滚动位置拉回顶部，避免停留在上一轮结果的中段 */
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const router = useRouter();
  const pathname = usePathname();
  /** 已预取过的地址，避免鼠标划过多条结果时重复请求 */
  const prefetchedRef = useRef<Set<string>>(new Set());

  /** 关闭并重置关键词与选中项（引用稳定，供 useOverlay 依赖） */
  const close = useCallback(() => {
    setOpen(false);
    setQ('');
    setActive(0);
  }, []);

  const dialogRef = useOverlay<HTMLDivElement>(open, close);

  /** 索引加载状态用 ref 同步读取，避免把「是否已发起请求」的判断塞进 effect 造成级联渲染 */
  const statusRef = useRef<LoadStatus>('idle');
  /** 静态武器 / 弹药索引：只请求一次，后续打开弹窗直接复用 */
  const baseItemsRef = useRef<SearchItem[] | null>(null);
  /** 当前索引快照：改枪码接口临时失败时保留上一次结果，避免已能搜到的方案突然消失 */
  const itemsRef = useRef<SearchItem[]>([]);
  /** 请求序号：静默刷新可能并发，只认最后一次发起的响应，防止旧数据覆盖新数据 */
  const requestSeqRef = useRef(0);
  /** 组件是否仍挂载：请求回来时避免对已卸载组件 setState */
  const aliveRef = useRef(true);
  useEffect(() => () => {
    aliveRef.current = false;
  }, []);

  /**
   * 懒加载搜索索引（在「打开弹窗」事件里调用，失败后点重试按钮可再次发起）
   * @description 武器 / 弹药索引构建期生成、内容稳定，只请求一次；
   *              改枪码存在运行时库、会随录入变化，每次打开都重新拉取，保证新方案立刻可搜
   * @returns 无
   */
  const loadIndex = useCallback((): void => {
    if (statusRef.current === 'loading') return;
    /** 本次请求的序号：响应回来时若已有更新的请求，直接丢弃 */
    const seq = ++requestSeqRef.current;
    const cachedBase = baseItemsRef.current;
    // 首次加载才显示骨架；已有静态索引时静默刷新改枪码，避免弹窗闪一下
    if (!cachedBase) {
      statusRef.current = 'loading';
      setStatus('loading');
    }

    const basePromise: Promise<SearchItem[]> = cachedBase
      ? Promise.resolve(cachedBase)
      : fetch('/search-index.json')
          .then((res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.json() as Promise<unknown>;
          })
          .then(normalizeIndex);

    const buildPromise: Promise<SearchItem[] | null> = fetch('/api/builds/search-index')
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<unknown>;
      })
      .then(normalizeBuildIndex)
      .catch((err: unknown) => {
        // 改枪码接口不可用不影响武器 / 弹药检索，返回 null 表示沿用上一次结果
        console.error('[SearchDialog] 改枪码搜索索引加载失败', err);
        return null;
      });

    Promise.all([basePromise, buildPromise])
      .then(([base, builds]) => {
        if (!aliveRef.current || seq !== requestSeqRef.current) return;
        const previousBuilds = itemsRef.current.filter((item) => item.type === 'build');
        const list = [...base, ...(builds ?? previousBuilds)];
        // 空索引只有「sync 没跑」或「字段改了」两种可能：按失败处理，否则界面会显示「已索引 0 把武器」，
        // 用户只会以为站内没数据，连重试入口都没有
        if (!list.length) throw new Error('搜索索引为空或字段格式不符');
        // 空数组不写缓存：否则下次重试会直接复用它，永远拿不到静态索引
        if (base.length) baseItemsRef.current = base;
        itemsRef.current = list;
        setItems(list);
        statusRef.current = 'ready';
        setStatus('ready');
      })
      .catch((err: unknown) => {
        console.error('[SearchDialog] 搜索索引加载失败', err);
        if (!aliveRef.current || seq !== requestSeqRef.current) return;
        statusRef.current = 'error';
        setStatus('error');
      });
  }, []);

  /** 打开弹窗并按需加载索引 */
  const openDialog = useCallback((): void => {
    setOpen(true);
    loadIndex();
  }, [loadIndex]);

  // 全局快捷键：Ctrl + K / ⌘ + K 唤起或关闭（与按钮上的键帽提示保持一致）
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      // 中文输入法组合期间按键不算快捷键，否则会打断正在拼写的输入
      if (event.isComposing) return;
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      if (open) close();
      else openDialog();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, close, openDialog]);

  // 打开后聚焦输入框（等弹层挂载完成）
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => inputRef.current?.focus(), 50);
    return () => clearTimeout(timer);
  }, [open]);

  /** 小写关键词，供匹配、高亮与空态判断共用 */
  const keyword = q.trim().toLowerCase();

  /**
   * 匹配结果：名称前缀 > 名称包含 > 别名 / 关联枪名 > 口径 > 标签 / 类别 > 适用场景；
   * total 保留真实命中数，用于页脚提示「还有更多，需细化关键词」
   */
  const matched = useMemo(() => {
    if (!keyword) return { list: [] as Hit[], total: 0 };
    const scored: Hit[] = [];
    for (const item of items) {
      const name = item.name.toLowerCase();
      if (name.startsWith(keyword)) {
        scored.push({ item, score: 0, kind: 'name' });
        continue;
      }
      if (name.includes(keyword)) {
        scored.push({ item, score: 1, kind: 'name' });
        continue;
      }
      if (item.alias?.some((alias) => alias.toLowerCase().includes(keyword))) {
        scored.push({ item, score: 2, kind: 'alias' });
        continue;
      }
      // 改枪码按关联枪名命中：搜「AN94」时方案本身未必带型号
      if ((item.weaponName ?? '').toLowerCase().includes(keyword)) {
        scored.push({ item, score: 2, kind: 'weapon' });
        continue;
      }
      if ((item.caliber ?? '').toLowerCase().includes(keyword)) {
        scored.push({ item, score: 3, kind: 'caliber' });
        continue;
      }
      if (item.tags?.some((tag) => tag.toLowerCase().includes(keyword))) {
        scored.push({ item, score: 4, kind: 'tag' });
        continue;
      }
      if ((item.category ?? '').toLowerCase().includes(keyword)) {
        scored.push({ item, score: 4, kind: 'category' });
        continue;
      }
      if (
        (item.scenario ?? '').toLowerCase().includes(keyword) ||
        (item.scenarioLabel ?? '').toLowerCase().includes(keyword)
      ) {
        scored.push({ item, score: 5, kind: 'scenario' });
      }
    }
    scored.sort((a, b) => a.score - b.score);
    return { list: limitByGroup(scored), total: scored.length };
  }, [keyword, items]);

  /** 展示用的分组：顺序即键盘遍历顺序（武器 → 弹药 → 改枪码） */
  const groups = useMemo(
    () =>
      [
        { type: 'weapon' as const, label: '武器', list: matched.list.filter((hit) => hit.item.type === 'weapon') },
        { type: 'ammo' as const, label: '弹药', list: matched.list.filter((hit) => hit.item.type === 'ammo') },
        { type: 'build' as const, label: '改枪码', list: matched.list.filter((hit) => hit.item.type === 'build') },
      ].filter((group) => group.list.length > 0),
    [matched.list]
  );

  /** 分组铺平后的线性列表，键盘选择与 aria-activedescendant 都基于它 */
  const flat = useMemo(() => groups.flatMap((group) => group.list), [groups]);

  /** 条目键 -> 线性下标，渲染时避免 O(n²) 查找 */
  const indexOf = useMemo(() => new Map(flat.map((hit, index) => [keyOf(hit.item), index])), [flat]);

  /** 结果集变化（如索引刚加载完）时下标可能越界，读取时统一夹紧 */
  const activeIndex = flat.length ? Math.min(active, flat.length - 1) : -1;
  const activeHit = activeIndex >= 0 ? flat[activeIndex] : undefined;

  // 键盘移动后把选中行滚进可视区（block: nearest 已可见时不滚动）
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    optionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex]);

  // 关键词变化即回顶：结果集整体替换后，保留旧滚动位置会让人误以为列表没更新
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [keyword]);

  /** 索引规模：空态提示「已索引多少内容」，比重复 placeholder 文案更有信息量 */
  const stats = useMemo(
    () => ({
      weapon: items.filter((item) => item.type === 'weapon').length,
      ammo: items.filter((item) => item.type === 'ammo').length,
      build: items.filter((item) => item.type === 'build').length,
    }),
    [items]
  );

  /** 空态热门口径：按弹药条数取前几名，避免硬编码游戏数据 */
  const suggestions = useMemo(() => {
    const count = new Map<string, number>();
    items.forEach((item) => {
      if (item.type !== 'ammo' || !item.caliber) return;
      count.set(item.caliber, (count.get(item.caliber) ?? 0) + 1);
    });
    return [...count.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_SUGGESTIONS)
      .map(([caliber]) => caliber);
  }, [items]);

  /**
   * 上下移动选中项（循环：首项再按 ↑ 跳到末项）
   * @param delta - 1 向下，-1 向上
   */
  const move = (delta: 1 | -1): void => {
    if (!flat.length) return;
    setActive((current) => {
      const from = Math.min(current, flat.length - 1);
      return (from + delta + flat.length) % flat.length;
    });
  };

  /**
   * 预取结果对应的路由：生产环境命中缓存后可秒开；开发环境 Next 不启用预取，调用无副作用
   * @param item - 鼠标悬浮或键盘选中的结果
   */
  const prefetch = useCallback(
    (item: SearchItem): void => {
      // 抽屉深链的 hash 不参与路由预取：预取时去掉，避免请求带锚点的地址
      const target = hrefOf(item).split('#')[0];
      if (prefetchedRef.current.has(target)) return;
      prefetchedRef.current.add(target);
      router.prefetch(target);
    },
    [router]
  );

  // 键盘选中项变化时同步预取：Enter 落下之前目标路由已经就绪
  useEffect(() => {
    if (!open || !activeHit) return;
    prefetch(activeHit.item);
  }, [open, activeHit, prefetch]);

  /**
   * 跳转到目标详情：弹药带 id 精确命中（按名称模糊检索会在 M855 / M855A1 这类同前缀弹种上选错）
   * @param item - 选中的搜索结果
   */
  const go = (item: SearchItem): void => {
    const href = hrefOf(item);
    close();
    /** 目标地址按「路径 + 查询」与 hash 拆开，用于判断是否只是同页锚点变化 */
    const [pathAndQuery, targetHash] = href.split('#');
    const targetPath = pathAndQuery.split('?')[0];
    if (targetHash && targetPath === pathname) {
      // 同页只变 hash（如已在 /weapons 又选中武器）：router.push 内部只走 pushState，不触发 hashchange，
      // 目标页面收不到通知就打不开抽屉，因此这里用浏览器原生赋值 hash，让 hashchange 正常派发
      window.location.hash = `#${targetHash}`;
      return;
    }
    // 路径变化才算整页跳转：弹窗关闭到新页面出现之间的空窗由顶部进度条兜住
    if (targetPath !== pathname) startRouteProgress();
    router.push(href);
  };

  /** 输入框键盘：↑↓ 选择、Enter 打开（输入法候选阶段不拦截，避免误触发跳转） */
  const onInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      move(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      move(-1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (activeHit) go(activeHit.item);
    }
  };

  /** 清空关键词并把焦点交还输入框 */
  const clearQuery = (): void => {
    setQ('');
    setActive(0);
    inputRef.current?.focus();
  };

  /** 点击热门口径：填入关键词并聚焦输入框，用户可直接继续细化 */
  const applySuggestion = (caliber: string): void => {
    setQ(caliber);
    setActive(0);
    inputRef.current?.focus();
  };

  /** 页脚结果计数：区分「无匹配 / 全部展示 / 仅展示前 N 条」 */
  const countText = !keyword
    ? ''
    : matched.total === 0
      ? '无匹配结果'
      : matched.total > matched.list.length
        ? `匹配 ${matched.total} 项 · 显示前 ${matched.list.length}`
        : `${matched.total} 项结果`;

  return (
    <>
      {/* 搜索入口：图标 + 提示文案 + 快捷键键帽（窄屏只留图标，避免挤压 LOGO 与主题按钮） */}
      <button
        type="button"
        onClick={openDialog}
        aria-label="搜索武器、弹药或改枪码（快捷键 Ctrl + K）"
        aria-keyshortcuts="Control+K Meta+K"
        className="flex h-8 items-center gap-2 text-xs text-muted border border-edge rounded-md px-2 sm:px-3 bg-bg/60 hover:border-accent/60 hover:text-main transition-colors"
      >
        <IconSearch className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">搜索全站…</span>
        <kbd className="key-chip hidden md:inline">Ctrl + K</kbd>
      </button>

      {/* 弹窗通过 Portal 挂到 body：Header 的 backdrop-blur 会成为 fixed 后代的包含块，
          直接渲染会把遮罩裁进头部那一条（浅色主题下尤其明显）。
          open 只由点击事件置为 true，SSR 阶段不会访问 document */}
      {open && typeof document !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 z-50 bg-[color:var(--overlay)] anim-fade flex items-start justify-center px-3 pt-[12vh] sm:px-4 sm:pt-24"
          onClick={close}
        >
          <div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="搜索武器、弹药或改枪码"
            tabIndex={-1}
            className="tac-panel tac-panel-plain w-full max-w-xl overflow-hidden rounded-xl p-2 anim-slide outline-none [box-shadow:var(--modal-shadow)]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* 输入区：聚焦时放大镜与底边一起转强调色，明确「输入中」 */}
            <div className="group flex items-center gap-2 border-b border-edge px-2 transition-colors focus-within:border-accent">
              <IconSearch className="w-4 h-4 shrink-0 text-muted transition-colors group-focus-within:text-accent" />
              <input
                ref={inputRef}
                value={q}
                onChange={(e) => {
                  setQ(e.target.value);
                  setActive(0);
                }}
                onKeyDown={onInputKeyDown}
                role="combobox"
                aria-label="搜索关键词（武器、弹药或改枪码）"
                aria-autocomplete="list"
                aria-expanded={groups.length > 0}
                aria-controls={groups.length > 0 ? listId : undefined}
                aria-activedescendant={activeHit ? `${listId}-opt-${activeIndex}` : undefined}
                placeholder="输入枪名、弹名、口径或方案名，如：M4 / M995 / 满改"
                className="w-full bg-transparent py-3 text-sm outline-none placeholder:text-muted"
              />
              {q && (
                <button
                  type="button"
                  onClick={clearQuery}
                  aria-label="清空关键词"
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-panel-hi hover:text-main"
                >
                  <IconCross className="h-3.5 w-3.5" />
                </button>
              )}
              <kbd className="key-chip hidden shrink-0 sm:inline">Esc</kbd>
            </div>

            {/* 结果区：窄屏限制高度，避免软键盘弹出后撑出屏幕；分组标题吸顶便于长列表定位。
                结构为 listbox > group > option，分组标题用 presentation，避免被读屏算成可选项 */}
            {groups.length > 0 && (
              <div
                ref={listRef}
                id={listId}
                role="listbox"
                aria-label="搜索结果"
                className="max-h-[50dvh] overflow-y-auto py-1 sm:max-h-80"
              >
                {groups.map((group) => (
                  <div key={group.type} role="group" aria-label={group.label}>
                    <div
                      role="presentation"
                      className="sticky top-0 z-10 flex items-baseline justify-between border-b border-edge bg-panel-hi px-3 py-1.5"
                    >
                      <span className="text-[10px] tracking-[0.18em] text-muted">{group.label}</span>
                      <span className="num text-[10px] text-muted">{group.list.length}</span>
                    </div>
                    {group.list.map((hit) => {
                      const { item } = hit;
                      const index = indexOf.get(keyOf(item));
                      // 键不在线性表里说明渲染数据与 flat 不同步：宁可少画一条，也不要用错误的兜底下标高亮别的行
                      if (index === undefined) return null;
                      const selected = index === activeIndex;
                      /** 改枪码结果不展示口径与穿透，改用场景 + 价格表达 */
                      const isBuild = item.type === 'build';
                      /** 弹药穿透徽章配色；武器与改枪码没有徽章，不参与取色 */
                      const tone = item.type === 'ammo' ? penTone(item.pen, item.tier) : '';
                      /** 行尾信息：改枪码为「枪名 · 场景」，其余为口径 */
                      const metaText = isBuild
                        ? [item.weaponName, item.scenarioLabel ?? buildScenarioLabel(item.scenario ?? '')]
                            .filter(Boolean)
                            .join(' · ')
                        : item.caliber ?? '';
                      const typeLabel = isBuild ? '改枪码' : item.type === 'weapon' ? '武器' : '弹药';
                      return (
                        <div
                          key={keyOf(item)}
                          id={`${listId}-opt-${index}`}
                          role="option"
                          aria-selected={selected}
                          ref={(node) => {
                            optionRefs.current[index] = node;
                          }}
                          onMouseEnter={() => {
                            setActive(index);
                            prefetch(item);
                          }}
                          onClick={() => go(item)}
                          className={`relative mx-1 flex cursor-pointer select-none items-center gap-2.5 rounded px-2.5 py-2 transition-colors ${
                            selected ? 'bg-[color:var(--accent-dim)]' : 'hover:bg-panel-hi'
                          }`}
                          title={`${item.name}${metaText ? ` · ${metaText}` : ''}`}
                          aria-label={`${typeLabel} ${item.name}`}
                        >
                          {/* 选中态左侧强调条：键盘移动时比底色更容易被余光捕捉 */}
                          <span
                            aria-hidden="true"
                            className={`absolute inset-y-1 left-0 w-[2px] rounded ${
                              selected ? 'bg-accent' : 'bg-transparent'
                            }`}
                          />
                          {/* 名称列：只有名称命中才高亮；别名 / 关联枪名命中时名称本身不含关键词，避免出现「无高亮却被选中」的错觉 */}
                          <span className="min-w-0 flex-1 truncate text-sm">
                            {isBuild && item.featured && (
                              <span className="mr-1 text-t5" aria-label="站内推荐">
                                ★
                              </span>
                            )}
                            {hit.kind === 'name' ? highlight(item.name, keyword) : item.name}
                            {isBuild && item.weaponName && (
                              <span className="num ml-1.5 text-[11px] text-muted">
                                {hit.kind === 'weapon'
                                  ? highlight(item.weaponName, keyword)
                                  : item.weaponName}
                              </span>
                            )}
                          </span>
                          {isBuild ? (
                            <>
                              <span className="shrink-0 rounded-[3px] border border-edge px-1.5 py-0.5 text-[10px] text-muted">
                                {item.scenarioLabel ?? buildScenarioLabel(item.scenario ?? '')}
                              </span>
                              <span className="num shrink-0 text-[11px] text-muted">
                                {item.price === null || item.price === undefined
                                  ? '价格待补充'
                                  : formatPriceWan(item.price)}
                              </span>
                            </>
                          ) : (
                            <>
                              {item.type === 'ammo' && item.pen !== undefined && (
                                <span
                                  className="num shrink-0 rounded-[3px] px-1.5 py-0.5 text-[10px]"
                                  style={{
                                    color: tone,
                                    backgroundColor: `color-mix(in srgb, ${tone} 14%, transparent)`,
                                  }}
                                >
                                  穿 {item.pen}
                                </span>
                              )}
                              {/* 口径列：按口径命中时在这里高亮，否则用户看不出为什么命中 */}
                              <span className="num max-w-[6.5rem] shrink-0 truncate text-right text-xs text-muted">
                                {hit.kind === 'caliber'
                                  ? highlight(item.caliber ?? '', keyword)
                                  : item.caliber}
                              </span>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}

            {/* 加载 / 失败 / 空态：不放进 listbox，空态含可聚焦按钮，塞进 listbox 会破坏 ARIA 结构 */}
            {groups.length === 0 && (
              <div className="py-1">
                {status === 'loading' && (
                  <div className="px-3 py-2" role="status" aria-label="搜索索引加载中">
                    <div className="sk h-4 w-3/5" />
                    <div className="sk mt-3 h-4 w-4/5" />
                    <div className="sk mt-3 h-4 w-2/5" />
                  </div>
                )}

                {status === 'error' && (
                  <div className="px-3 py-6 text-center">
                    <p className="text-sm text-danger">搜索索引不可用，请检查网络后重试</p>
                    <button
                      type="button"
                      onClick={loadIndex}
                      className="mt-3 rounded border border-edge px-3 py-1.5 text-xs text-muted transition-colors hover:border-accent hover:text-accent"
                    >
                      重新加载
                    </button>
                  </div>
                )}

                {status === 'ready' && !keyword && (
                  <div className="px-3 py-4">
                    <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm text-muted">
                      <IconSearch className="mr-0.5 h-4 w-4 shrink-0" />
                      已索引
                      <span className="num text-main">{stats.weapon}</span>
                      把武器 ·
                      <span className="num text-main">{stats.ammo}</span>
                      种弹药
                      {stats.build > 0 && (
                        <>
                          {' '}·{' '}
                          <span className="num text-main">{stats.build}</span>
                          套改枪码
                        </>
                      )}
                    </p>
                    {suggestions.length > 0 && (
                      <div className="mt-4">
                        <p className="mb-2 text-[10px] tracking-[0.18em] text-muted">热门口径</p>
                        <div className="flex flex-wrap gap-1.5">
                          {suggestions.map((caliber) => (
                            <button
                              key={caliber}
                              type="button"
                              onClick={() => applySuggestion(caliber)}
                              className="num rounded border border-edge bg-bg px-2 py-1 text-xs text-muted transition-colors hover:border-accent hover:text-accent"
                            >
                              {caliber}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {status === 'ready' && keyword && matched.total === 0 && (
                  <div className="px-3 py-6 text-center text-sm text-muted">
                    没有找到「{q.trim()}」，试试更短的关键词或直接搜口径
                  </div>
                )}
              </div>
            )}

            {/* 页脚：左侧结果计数（读屏播报），右侧键位提示（触屏隐藏）；
                触屏且无计数时整条隐藏，避免空态/空结果下多出一条无信息量的分隔带 */}
            <div
              className={`items-center gap-2 border-t border-edge px-2 py-2 text-[11px] text-muted ${
                countText ? 'flex' : 'hidden sm:flex'
              }`}
            >
              <span className="num" aria-live="polite">
                {countText}
              </span>
              <span className="ml-auto hidden items-center gap-3 sm:flex">
                <span className="flex items-center gap-1">
                  <kbd className="key-chip">↑</kbd>
                  <kbd className="key-chip">↓</kbd>
                  <span className="ml-0.5">选择</span>
                </span>
                <span className="flex items-center gap-1">
                  <kbd className="key-chip">Enter</kbd>
                  <span className="ml-0.5">打开</span>
                </span>
                <span className="flex items-center gap-1">
                  <kbd className="key-chip">Esc</kbd>
                  <span className="ml-0.5">关闭</span>
                </span>
              </span>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
