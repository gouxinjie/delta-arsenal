/**
 * @component BuildCodeBrowser
 * @description 改枪码浏览器：场景 Tab（烽火地带 / 全面战场）+ 枪械 / 价格区间 / 排序筛选，
 *              枪械筛选走「分类 → 武器」双栏弹窗（与游戏内枪械分类面板一致），
 *              价格与排序改用自定义下拉面板（选中项强调色实底），不再依赖原生 select，
 *              卡片展示方案名、关联武器图、改装总价、方案标签与备注，底部一键复制改枪码
 *              （Clipboard API 不可用时回退 execCommand）；面板参数统一跳武器图鉴查看，不在此重复；
 *              每张卡片带「编辑」入口，点击后打开预填的编辑抽屉，保存需入库口令
 * @author gouxinjie
 * @created 2026-11-27
 * @updated 2026-12-03（卡片标题接入方案详情页，武器名改用抽屉深链）
 */
'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import SmartImage from '@/components/commons/SmartImage';
import BuildCodeEditor from '@/components/commons/BuildCodeEditor';
import Drawer from '@/components/commons/Drawer';
import FilterDropdown from '@/components/commons/FilterDropdown';
import PickerTrigger from '@/components/commons/PickerTrigger';
import WeaponPickerDialog from '@/components/commons/WeaponPickerDialog';
import {
  IconCheck,
  IconCopy,
  IconEdit,
  IconRifle,
  IconReset,
  IconWrench,
} from '@/components/commons/icons';
import {
  BUILD_PRICE_RANGES,
  BUILD_SCENARIOS,
  BUILD_SORT_OPTIONS,
  BUILD_TAG_BASE_CLASS,
  BUILD_TAG_CARD_CLASS,
  getBuildTagClass,
} from '@/constants/build-code';
import { copyText } from '@/lib/clipboard';
import { formatPriceWan } from '@/lib/format';
import { weaponDrawerHref } from '@/lib/weapon-link';
import { buildWeaponGroups } from '@/lib/weapon-picker';
import type {
  BuildCodeRecord,
  BuildCodeView,
  BuildScenario,
  BuildWeaponOption,
} from '@/types/build-code';

/** 复制按钮状态：idle 待复制 / copied 成功 / failed 失败（提示手动选择） */
type CopyState = 'idle' | 'copied' | 'failed';

/** 价格筛选下拉项：常量表只做一次映射，避免每次渲染生成新数组 */
const PRICE_FILTER_OPTIONS = BUILD_PRICE_RANGES.map(({ value, label }) => ({ value, label }));

/**
 * 单个改枪方案卡片（复制状态就地维护，避免整个列表重渲染）
 * @description 悬停高亮走 tac-hover-border：`.tac-panel:hover` 是未分层样式（优先级高于所有
 *              @layer utilities），会盖掉 Tailwind 的 hover:border-accent/40，只有专门的
 *              `.tac-panel.tac-hover-border:hover` 才能把边框提到强调色
 * @param props.item - 构建期补全后的方案展示模型
 * @param props.onEdit - 打开编辑抽屉（保存需入库口令）
 */
function BuildCard({ item, onEdit }: { item: BuildCodeView; onEdit: () => void }) {
  const [copyState, setCopyState] = useState<CopyState>('idle');
  /** 复制结果提示的自动复位定时器，卸载时必须清理 */
  const timerRef = useRef<number | null>(null);
  /** 组件是否仍挂载：copyText 是异步的，期间用户切换筛选会卸载本卡片，不能对已卸载组件 setState */
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  /** 点击复制：成功 1.8s 后复位，失败保留更久便于看清提示 */
  const handleCopy = useCallback(async () => {
    const ok = await copyText(item.code);
    // 复制期间卡片被筛选切换卸载：放弃后续的状态写入与定时器注册
    if (!aliveRef.current) return;
    setCopyState(ok ? 'copied' : 'failed');
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopyState('idle'), ok ? 1800 : 3200);
  }, [item.code]);

  return (
    <article className="tac-panel tac-panel-plain tac-hover-border group flex flex-col overflow-hidden rounded-md transition-colors">
      {/* 头部：推荐星标 + 方案名 + 录入日期（只留月日，完整日期放 title） */}
      <div className="px-4 pb-2 pt-2.5">
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 text-[15px] font-semibold leading-snug tracking-wide">
            {item.featured && (
              <span className="mr-1 text-t5" aria-label="站内推荐">
                ★
              </span>
            )}
            <Link
              href={`/builds/${encodeURIComponent(item.id)}`}
              title="查看方案详情"
              className="rounded transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
            >
              {item.title}
            </Link>
          </h3>
          {/* 右侧操作组：编辑入口 + 改装总价。价格用「23万」压缩长度，完整数字放 title，无价格时标注待补充 */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onEdit}
              aria-label={`编辑方案：${item.title}`}
              title="编辑这套方案（保存需入库口令）"
              className="flex h-6 items-center gap-1 rounded border border-edge/70 px-1.5 text-[11px] text-muted transition-colors hover:border-accent/60 hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
            >
              <IconEdit className="h-3 w-3" />
              编辑
            </button>
            <span
              className="num pt-0.5 text-[15px] font-bold leading-none text-main"
              title={
                item.price === null
                  ? '改装总价待补充'
                  : `改装总价 ${item.price.toLocaleString('en-US')} 哈夫币`
              }
            >
              {item.price === null ? (
                <span className="text-[10px] font-normal text-muted/60">待补充</span>
              ) : (
                formatPriceWan(item.price)
              )}
            </span>
          </div>
        </div>
        <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
          {item.weapon ? (
            <Link
              href={weaponDrawerHref(item.weapon.id)}
              className="truncate rounded transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
            >
              {item.weapon.name}
            </Link>
          ) : (
            <span className="truncate">{item.weaponName}</span>
          )}
          {item.weapon?.caliber && (
            <span className="num rounded bg-accent/10 px-1 py-px font-medium text-accent">
              {item.weapon.caliber}
            </span>
          )}
          {/* 录入日期退到武器行末（ml-auto 贴右），完整日期放 title */}
          {item.createdAt && (
            <span
              className="num ml-auto shrink-0 text-[10px] text-muted/45"
              title={`录入于 ${item.createdAt}`}
            >
              {item.createdAt.slice(5).replace('-', '/')}
            </span>
          )}
        </p>
      </div>

      {/* 图片区：内嵌圆角图卡（不用贯穿分隔线把卡片切成条带）。
          用固定高度而非宽高比：窄屏单列时卡片变宽，按比例会把图拉得过高，
          固定 108px 让三列与单列的行高一致，整卡高度也能稳定压住。
          底色用页面底（bg-bg 实底）+ /70 描边：卡片头部是 panel 渐变面，若图槽只叠半透明底
          两者会糊成一片，实底深一档才能看出「凹槽」，与武器图鉴卡片保持同一套层次。
          hover 时枪械轻微放大增加响应感 */}
      <div className="mx-4 overflow-hidden rounded border border-edge/70">
        <div className="thumb-bg flex h-[108px] items-center justify-center bg-thumb-slot px-4">
          <SmartImage
            src={item.weapon?.image ?? ''}
            alt={item.weaponName}
            className="weapon-img max-h-[88%] max-w-full object-contain transition-transform duration-300 group-hover:scale-[1.04]"
            fallback={
              <span className="flex items-center justify-center text-muted/30">
                <IconRifle className="h-12 w-12" />
              </span>
            }
          />
        </div>
      </div>

      {/* 标签 + 备注：图卡下方合成一块，标签在前做玩法定位，备注限两行避免撑高同排卡片；
          flex-1 让不同备注长度的卡片把底部操作条压到同一水平线 */}
      <div className="flex flex-1 flex-col gap-1.5 px-4 pb-2.5 pt-3.5">
        {item.tags.length > 0 && (
          <ul className="flex flex-wrap gap-1.5">
            {item.tags.map((tag) => (
              <li
                key={tag}
                className={`${BUILD_TAG_BASE_CLASS} ${BUILD_TAG_CARD_CLASS} ${getBuildTagClass(tag)}`}
              >
                {tag}
              </li>
            ))}
          </ul>
        )}
        {item.note && (
          <p className="line-clamp-2 text-[12px] leading-relaxed text-muted" title={item.note}>
            {item.note}
          </p>
        )}
      </div>

      {/* 底部操作：整行是复制热区（代码可整段选中，Clipboard API 不可用时手动兜底）；
          整条默认铺淡强调色底 + 强调色上边线，让它与上方内容区分成一条可行区域；
          右侧「复制」胶囊直接实心强调色，hover 整行再提亮一档，点击反馈明确；
          成功转绿、失败转红；mt-auto 把操作条压到卡片底部对齐 */}
      <button
        type="button"
        onClick={handleCopy}
        aria-live="polite"
        title="点击复制改枪码，也可手动选中后复制"
        className={`group mt-auto flex w-full cursor-pointer items-center gap-2.5 border-t px-4 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/60 ${
          copyState === 'copied'
            ? 'border-t2/30 bg-t2/10'
            : copyState === 'failed'
              ? 'border-danger/30 bg-danger/10'
              : 'border-accent/25 bg-accent/10 hover:bg-accent/15 active:bg-accent/20'
        }`}
      >
        <span
          className={`num min-w-0 flex-1 select-all break-all text-[11px] leading-relaxed transition-colors ${
            copyState === 'copied'
              ? 'text-t2'
              : copyState === 'failed'
                ? 'text-danger'
                : 'text-main/80 group-hover:text-main'
          }`}
        >
          {item.code}
        </span>
        <span
          className={`flex shrink-0 items-center gap-1 rounded border px-2 py-1 text-[12px] font-medium leading-none text-[color:var(--on-accent)] transition-[filter,background-color,border-color] ${
            copyState === 'copied'
              ? 'border-t2 bg-t2'
              : copyState === 'failed'
                ? 'border-danger bg-danger'
                : 'border-accent bg-accent group-hover:brightness-110'
          }`}
        >
          {copyState === 'copied' ? (
            <IconCheck className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <IconCopy className="h-3.5 w-3.5 shrink-0" />
          )}
          {copyState === 'copied' ? '已复制' : copyState === 'failed' ? '手动选中' : '复制'}
        </span>
      </button>
    </article>
  );
}

/** BuildCodeBrowser 组件入参 */
interface BuildCodeBrowserProps {
  /** 全部方案（构建期已关联武器、补齐面板） */
  builds: BuildCodeView[];
  /** 全量武器（枪械筛选弹窗的数据源，来自 weapons 表，不随方案多少变化） */
  weapons: BuildWeaponOption[];
  /** 原始记录（与 builds 同源），供编辑抽屉预填未被展示模型保留的字段 */
  records: BuildCodeRecord[];
  /** 默认录入日期（编辑记录缺 createdAt 时兜底，由服务端传入避免水合差异） */
  defaultDate: string;
}

export default function BuildCodeBrowser({
  builds,
  weapons,
  records,
  defaultDate,
}: BuildCodeBrowserProps) {
  /** 当前场景（默认烽火地带，全面战场后续补充） */
  const [scenario, setScenario] = useState<BuildScenario>('firestorm');
  /** 枪械筛选：'all' 表示不筛选，其余为武器展示名 */
  const [weaponFilter, setWeaponFilter] = useState('all');
  /** 价格区间筛选：值为 BUILD_PRICE_RANGES 的 value */
  const [priceFilter, setPriceFilter] = useState('all');
  /** 排序方式（默认价格从高到低） */
  const [sort, setSort] = useState<string>('price-desc');
  /** 枪械筛选弹窗是否打开 */
  const [pickerOpen, setPickerOpen] = useState(false);
  /** 正在编辑的原始记录（null 表示编辑抽屉关闭） */
  const [editing, setEditing] = useState<BuildCodeRecord | null>(null);
  /** 编辑记录在卡片上解析出的武器 id：记录里的枪名是别名时也能正确预填 */
  const [editingWeaponId, setEditingWeaponId] = useState('');
  /** 编辑保存后的轻提示：抽屉关闭后仍能看到反馈 */
  const [flash, setFlash] = useState('');
  /** 轻提示自动消失的定时器（卸载时清理） */
  const flashTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    },
    []
  );

  /** 原始记录索引：卡片只持有展示模型，编辑时按 id 找回完整字段 */
  const recordById = useMemo(() => {
    const map = new Map<string, BuildCodeRecord>();
    for (const record of records) map.set(record.id, record);
    return map;
  }, [records]);

  /** 关闭编辑抽屉（放弃未提交的修改） */
  const closeEditor = useCallback(() => {
    setEditing(null);
    setEditingWeaponId('');
  }, []);

  /**
   * 打开编辑抽屉
   * @param id - 记录 id
   * @param weaponId - 卡片上已解析的武器 id；记录里的枪名是别名时也能正确预填
   * @description 打开前清掉上一条保存提示，避免 toast 叠在新抽屉之上
   */
  const openEditor = useCallback(
    (id: string, weaponId: string) => {
      const record = recordById.get(id);
      if (!record) return;
      if (flashTimerRef.current !== null) {
        window.clearTimeout(flashTimerRef.current);
        flashTimerRef.current = null;
      }
      setFlash('');
      setEditingWeaponId(weaponId);
      setEditing(record);
    },
    [recordById]
  );

  /** 编辑保存成功：关闭抽屉并短暂提示，列表已由 router.refresh 与 revalidatePath 刷新 */
  const handleSaved = useCallback((message: string) => {
    setEditing(null);
    setFlash(message);
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlash(''), 3600);
  }, []);

  /** 各场景方案数量（Tab 角标，统计全量而非当前筛选结果） */
  const scenarioCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const item of BUILD_SCENARIOS) counts[item.value] = 0;
    for (const build of builds) counts[build.scenario] = (counts[build.scenario] ?? 0) + 1;
    return counts;
  }, [builds]);

  /**
   * 枪械筛选弹窗的数据：以武器图鉴全量武器为底，按类别分组
   * @description 不能从方案反推：某把枪暂无方案时也要能在面板里看到（否则数据少时整栏空空），
   *              因此直接铺 weapons 表；分组排序与去重口径统一在 lib/weapon-picker，
   *              与录入器的枪械弹窗共用；方案里存在但武器表未收录的枪名补进「其他」，
   *              保证这些方案仍可被筛到
   */
  const weaponGroups = useMemo(
    () =>
      buildWeaponGroups(
        weapons,
        builds.map((build) => ({
          category: build.weapon?.category,
          name: build.weapon?.name ?? build.weaponName,
        }))
      ),
    [weapons, builds]
  );

  /** 关闭枪械筛选弹窗（放弃未确认的草稿选择） */
  const closePicker = useCallback(() => setPickerOpen(false), []);

  /** 确认枪械筛选：写入选中武器并关闭弹窗（'all' 表示清除筛选） */
  const applyWeaponFilter = useCallback((weapon: string) => {
    setWeaponFilter(weapon);
    setPickerOpen(false);
  }, []);

  /** 复位三个筛选条件（场景 Tab 属于浏览位置，不随重置变化） */
  const resetFilters = useCallback(() => {
    setWeaponFilter('all');
    setPriceFilter('all');
    setSort('price-desc');
  }, []);

  /**
   * 待展示方案：场景 → 枪械 → 价格区间逐层过滤，再排序
   * @description 价格未标注的方案不参与区间筛选，排序时统一沉底（避免被当成 0 元置顶）
   */
  const list = useMemo(() => {
    const range = BUILD_PRICE_RANGES.find((item) => item.value === priceFilter) ?? BUILD_PRICE_RANGES[0];
    const filtered = builds.filter((build) => {
      if (build.scenario !== scenario) return false;
      if (weaponFilter !== 'all' && (build.weapon?.name ?? build.weaponName) !== weaponFilter) {
        return false;
      }
      if (priceFilter !== 'all') {
        if (build.price === null) return false;
        if (build.price < range.min || build.price >= range.max) return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sort === 'newest') return b.createdAt.localeCompare(a.createdAt);
      if (a.price === null && b.price === null) return 0;
      if (a.price === null) return 1;
      if (b.price === null) return -1;
      return sort === 'price-asc' ? a.price - b.price : b.price - a.price;
    });
  }, [builds, scenario, weaponFilter, priceFilter, sort]);

  /** 当前结果的均价：只统计标了价格的方案，用于给「贵 / 便宜」一个直观参照 */
  const averagePrice = useMemo(() => {
    const prices = list.map((item) => item.price).filter((price): price is number => price !== null);
    if (prices.length === 0) return null;
    return Math.round(prices.reduce((sum, price) => sum + price, 0) / prices.length);
  }, [list]);

  return (
    <div>
      {/* 筛选栏：窄屏 2 列、桌面单行；重置按钮固定靠右 */}
      <div className="tac-panel tac-panel-plain mb-3 flex flex-wrap items-center gap-2 rounded-lg p-2.5 sm:mb-4 sm:p-3">
        <span className="hidden text-[12px] tracking-[0.16em] text-muted sm:inline">筛选</span>
        <div className="grid flex-1 grid-cols-2 gap-2 sm:flex sm:flex-none sm:gap-2">
          <div className="col-span-2 sm:w-44">
            {/* 枪械筛选不走原生下拉：点开「分类 → 武器」双栏弹窗，与游戏内分类面板一致；
                选中后显示枪名并截断，完整名称在弹窗里可回看 */}
            <PickerTrigger
              label={weaponFilter === 'all' ? '按枪械筛选' : `按枪械筛选，当前 ${weaponFilter}`}
              text={weaponFilter === 'all' ? '筛选枪械' : weaponFilter}
              isPlaceholder={weaponFilter === 'all'}
              expanded={pickerOpen}
              onClick={() => setPickerOpen(true)}
            />
          </div>
          <div className="sm:w-32">
            <FilterDropdown
              label="按价格筛选"
              value={priceFilter}
              onChange={setPriceFilter}
              options={PRICE_FILTER_OPTIONS}
            />
          </div>
          <div className="sm:w-32">
            <FilterDropdown
              label="排序方式"
              value={sort}
              onChange={setSort}
              options={BUILD_SORT_OPTIONS}
            />
          </div>
        </div>
        <button
          type="button"
          onClick={resetFilters}
          className="ml-auto flex items-center gap-1.5 rounded border border-danger/50 bg-danger/10 px-3 py-2 text-[12px] text-danger transition-colors hover:bg-danger/20 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-danger/60 sm:text-[13px]"
        >
          <IconReset className="h-3.5 w-3.5" />
          重置
        </button>
      </div>

      {/* 场景 Tab：整行两等分，选中态强调色描边 + 底部高亮线 */}
      <div
        role="tablist"
        aria-label="改枪码适用场景"
        className="mb-3 grid grid-cols-2 overflow-hidden rounded-lg border border-edge bg-panel/40 sm:mb-4"
      >
        {BUILD_SCENARIOS.map((item) => {
          const active = scenario === item.value;
          return (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setScenario(item.value)}
              className={`relative py-2.5 text-[13px] font-semibold tracking-wide transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/60 ${
                active ? 'bg-accent/10 text-accent' : 'text-muted hover:text-main'
              }`}
            >
              {item.label}
              <span
                className={`num ml-2 rounded px-1.5 py-0.5 text-[10px] font-normal transition-colors ${
                  active ? 'bg-accent/15 text-accent' : 'bg-panel-hi text-muted/70'
                }`}
              >
                {scenarioCounts[item.value] ?? 0}
              </span>
              {active && (
                <span className="absolute inset-x-0 bottom-0 h-0.5 bg-accent" aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>

      {/* 结果计数：说明当前筛选后的总量；录入入口已上移到页头操作区（抽屉打开） */}
      <p className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-muted">
        <span>
          共 <b className="num text-accent">{list.length}</b> 套方案
        </span>
        {averagePrice !== null && (
          <span className="text-muted/60">
            · 均价 <span className="num">{(averagePrice / 10000).toFixed(1)} 万</span>
          </span>
        )}
        {list.length > 0 && (
          <span className="hidden text-muted/60 sm:inline">· 点击卡片底部复制改枪码</span>
        )}
      </p>

      {/* 编辑保存成功提示：固定定位，不受页面滚动位置影响；3.6s 后自动消失 */}
      {flash && (
        <div
          role="status"
          aria-live="polite"
          className="anim-fade pointer-events-none fixed bottom-5 left-1/2 z-[60] w-[calc(100%-1.5rem)] max-w-[420px] -translate-x-1/2 sm:bottom-6"
        >
          <div className="flex items-center gap-2 rounded-lg border border-t2/40 bg-panel px-3.5 py-2.5 text-[13px] text-t2 [box-shadow:var(--drawer-shadow)]">
            <IconCheck className="h-4 w-4 shrink-0" />
            <span className="min-w-0">{flash}</span>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-x-3 sm:gap-y-4 xl:grid-cols-3">
        {list.map((item) => (
          <BuildCard
            key={item.id}
            item={item}
            onEdit={() => openEditor(item.id, item.weapon?.id ?? '')}
          />
        ))}
      </div>

      {/* 空状态：区分「该场景尚未收录」与「筛选无结果」，避免用户误以为数据丢失 */}
      {list.length === 0 && (
        <div className="tac-panel tac-panel-plain flex flex-col items-center gap-2 rounded-lg px-4 py-12 text-center">
          <IconWrench className="h-8 w-8 text-muted/40" />
          <p className="text-sm text-muted">
            {priceFilter !== 'all' || weaponFilter !== 'all'
              ? '当前筛选条件下没有方案，试试放宽条件或重置筛选'
              : '该场景的改枪码正在整理中，敬请期待'}
          </p>
          {(priceFilter !== 'all' || weaponFilter !== 'all') && (
            <button
              type="button"
              onClick={resetFilters}
              className="rounded border border-edge px-3 py-1.5 text-[12px] text-muted transition-colors hover:border-accent hover:text-accent"
            >
              重置筛选
            </button>
          )}
        </div>
      )}

      {/* 枪械筛选弹窗：仅在打开时挂载，初始草稿值直接取当前筛选，无需额外的重置副作用 */}
      {pickerOpen && (
        <WeaponPickerDialog
          groups={weaponGroups}
          value={weaponFilter}
          onClose={closePicker}
          onConfirm={applyWeaponFilter}
        />
      )}

      {/* 编辑抽屉：与录入器共用同一个表单，传入原始记录即切换为编辑态（保存需入库口令）；
          key 用记录 id 保证切换方案时表单状态彻底重建 */}
      {editing && (
        <Drawer
          open
          onClose={closeEditor}
          ariaLabel={`编辑改枪码：${editing.title?.trim() || editing.weapon}`}
          overlay="soft"
          panelClassName="sm:w-[min(1120px,94vw)]"
        >
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-edge/60 py-3 pl-4 pr-14">
            <h2 className="flex items-center gap-2 text-[14px] font-semibold text-accent">
              <span className="h-3.5 w-[3px] rounded-sm bg-accent" aria-hidden="true" />
              编辑改枪码
            </h2>
            <p className="hidden text-[11px] text-muted sm:block">
              修改后点「保存修改」，同样需要入库口令
            </p>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
            <BuildCodeEditor
              key={editing.id}
              weapons={weapons}
              existing={records}
              defaultDate={defaultDate}
              initial={editing}
              initialWeaponId={editingWeaponId}
              embedded
              onSaved={handleSaved}
            />
          </div>
        </Drawer>
      )}
    </div>
  );
}
