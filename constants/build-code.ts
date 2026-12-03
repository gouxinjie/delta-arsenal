/**
 * 改枪码模块展示常量（场景 / 价格区间 / 排序 / 方案标签）
 * @description 场景文案与筛选选项只在这里定义一份，服务端页面与客户端浏览器组件共用，
 *              避免两处各写一套中文文案造成筛选值与展示不一致。
 * @author gouxinjie
 * @created 2026-11-27
 * @updated 2026-12-03（合并「火力压制 / 超高射速」，新增「远战适用」，中近距离改用黄绿）
 */

import type { BuildScenario } from '@/types/build-code';

/** 场景 Tab 配置（顺序即页面展示顺序，默认第一个） */
export const BUILD_SCENARIOS: readonly { value: BuildScenario; label: string }[] = [
  { value: 'firestorm', label: '烽火地带' },
  { value: 'allout', label: '全面战场' },
];

/**
 * 场景值 -> 中文文案
 * @param scenario - 场景标识
 * @returns 中文文案；未登记的场景回退为「未知场景」
 */
export function buildScenarioLabel(scenario: string): string {
  return BUILD_SCENARIOS.find((item) => item.value === scenario)?.label ?? '未知场景';
}

/**
 * 价格区间筛选项（单位：哈夫币；max 为开区间上界）
 * @description 档位沿用社区「10w 左右」的说法，实际区间按每 10 万一段取相邻两档的中点：
 *              10w左右 0–15 万、20w左右 15–25 万、30w左右 25–35 万、40w左右 35–45 万、
 *              50w以上 45 万起；各档首尾相接，不重不漏。
 *              标签里的 w 按设计稿保留（社区口语写法，等价于「万」），与卡片价格展示的「万」并存
 */
export const BUILD_PRICE_RANGES: readonly { value: string; label: string; min: number; max: number }[] = [
  { value: 'all', label: '全部价格', min: 0, max: Number.POSITIVE_INFINITY },
  { value: 'around-100k', label: '10w左右', min: 0, max: 150_000 },
  { value: 'around-200k', label: '20w左右', min: 150_000, max: 250_000 },
  { value: 'around-300k', label: '30w左右', min: 250_000, max: 350_000 },
  { value: 'around-400k', label: '40w左右', min: 350_000, max: 450_000 },
  { value: 'above-450k', label: '50w以上', min: 450_000, max: Number.POSITIVE_INFINITY },
];

/** 排序方式（默认按价格从高到低，符合「越贵越满改」的阅读习惯） */
export type BuildSortKey = 'price-desc' | 'price-asc' | 'newest';

/** 排序下拉项 */
export const BUILD_SORT_OPTIONS: readonly { value: BuildSortKey; label: string }[] = [
  { value: 'price-desc', label: '价格从高到低' },
  { value: 'price-asc', label: '价格从低到高' },
  { value: 'newest', label: '最新发布' },
];

/** 预置标签及其胶囊配色 */
export interface BuildTagOption {
  /** 标签文案（即数据文件 tags 里的取值） */
  label: string;
  /** 胶囊配色类名：边框 / 底 / 字；用语义色令牌 + 透明度，暗浅主题自动适配 */
  className: string;
}

/**
 * 方案标签预置词（卡片上的玩法关键词）
 * @description 预置词用于录入器快捷点选，数据文件里的自定义标签同样合法（走中性配色）；
 *              只在这里维护一份，避免各处自造近义词（如「稳定」/「稳」并存）。
 *              配色按语义分配，同一标签在卡片与录入器上颜色完全一致
 */
export const BUILD_TAG_OPTIONS: readonly BuildTagOption[] = [
  { label: '高性价比', className: 'border-t2/35 bg-t2/12 text-t2' },
  { label: '新手推荐', className: 'border-tone-cyan/35 bg-tone-cyan/12 text-tone-cyan' },
  { label: '以小博大', className: 'border-t4/35 bg-t4/12 text-t4' },
  { label: '腰射专用', className: 'border-tone-pink/35 bg-tone-pink/12 text-tone-pink' },
  { label: '近战适用', className: 'border-danger/35 bg-danger/12 text-danger' },
  { label: '远战适用', className: 'border-info/35 bg-info/12 text-info' },
  { label: '满改神器', className: 'border-t5/35 bg-t5/12 text-t5' },
  { label: '后坐力稳', className: 'border-t3/35 bg-t3/12 text-t3' },
  { label: '架枪稳定', className: 'border-tone-magenta/35 bg-tone-magenta/12 text-tone-magenta' },
  { label: '中近距离', className: 'border-tone-lime/35 bg-tone-lime/12 text-tone-lime' },
  { label: '火力压制', className: 'border-accent/35 bg-accent/12 text-accent' },
];

/** 标签胶囊基础类名（边框 / 圆角 / 字重），字号与内距由使用场景各自决定 */
export const BUILD_TAG_BASE_CLASS =
  'inline-flex items-center rounded-[4px] border font-medium leading-none';

/** 卡片标签尺寸：列表卡片与录入预览共用，保持紧凑、一行能放下更多标签 */
export const BUILD_TAG_CARD_CLASS = 'px-2.5 py-1 text-[12px]';

/** 录入器可选标签尺寸：可点击控件，比卡片标签放大一档便于点按与辨认 */
export const BUILD_TAG_PICKER_CLASS = 'px-3 py-1.5 text-[13px]';

/** 未登记的自定义标签配色：中性灰蓝，避免与预置的语义色混淆 */
export const BUILD_TAG_FALLBACK_CLASS = 'border-edge bg-panel-hi text-muted';

/**
 * 已合并 / 下架的历史标签配色
 * @description 「超高射速」与「火力压制」语义重叠，已从预置词中移除；
 *              库内仍可能留有旧标签，沿用原黄绿配色，避免历史卡片因失去预置色而变灰
 */
const BUILD_TAG_LEGACY_CLASS: Readonly<Partial<Record<string, string>>> = {
  超高射速: 'border-tone-lime/35 bg-tone-lime/12 text-tone-lime',
};

/**
 * 取标签配色类名
 * @param label - 标签文案
 * @returns 预置标签的语义色类名；历史标签沿用原配色；其他自定义标签返回中性配色
 */
export function getBuildTagClass(label: string): string {
  return (
    BUILD_TAG_OPTIONS.find((option) => option.label === label)?.className ??
    BUILD_TAG_LEGACY_CLASS[label] ??
    BUILD_TAG_FALLBACK_CLASS
  );
}

/** 单条方案最多展示的标签数量（超出会挤压卡片宽度，也削弱重点） */
export const BUILD_TAG_LIMIT = 4;

/** 单个标签的最大字符数（中文按字计，超出部分截断） */
export const BUILD_TAG_MAX_LENGTH = 8;

/**
 * 归一方案标签：去首尾空白、去重、丢弃空值、截断超长、限制数量
 * @description 数据文件是人工维护的，可能手写空格 / 重复 / 超长标签，
 *              统一在这里清洗，卡片与录入器共用同一套规则
 * @param tags - 原始标签数组（数据文件可能缺失或非数组）
 * @returns 清洗后的标签数组；输入非法时返回空数组
 */
export function normalizeBuildTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];

  const result: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const value = raw.trim().slice(0, BUILD_TAG_MAX_LENGTH);
    if (!value || result.includes(value)) continue;
    result.push(value);
    if (result.length >= BUILD_TAG_LIMIT) break;
  }
  return result;
}
