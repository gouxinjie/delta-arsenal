/**
 * @component BuildCodeEditor
 * @description 改枪码录入 / 编辑器：粘贴改枪码自动识别武器 / 场景，补齐方案名、价格、方案标签与备注，
 *              填好口令后「直接入库」（POST /api/builds 写入 data/builds.db，列表立即刷新）；
 *              传入 initial 时切换为编辑态：预填全部字段、id 不变、保存走 PUT，同样需要入库口令；
 *              无口令时可存本机 localStorage 草稿，并下载「已入库 + 草稿」合并的 JSON 作备份
 *              （面板数值统一由武器图鉴承载，录入器不再重复维护）
 * @author gouxinjie
 * @created 2026-11-27
 * @updated 2026-12-02（支持编辑已有方案）
 */
'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import FilterDropdown from '@/components/commons/FilterDropdown';
import PickerTrigger from '@/components/commons/PickerTrigger';
import WeaponPickerDialog from '@/components/commons/WeaponPickerDialog';
import SmartImage from '@/components/commons/SmartImage';
import { IconCopy, IconRifle } from '@/components/commons/icons';
import {
  BUILD_SCENARIOS,
  BUILD_TAG_BASE_CLASS,
  BUILD_TAG_CARD_CLASS,
  BUILD_TAG_LIMIT,
  BUILD_TAG_MAX_LENGTH,
  BUILD_TAG_OPTIONS,
  BUILD_TAG_PICKER_CLASS,
  buildScenarioLabel,
  getBuildTagClass,
} from '@/constants/build-code';
import {
  getDraftsServerSnapshot,
  getDraftsSnapshot,
  subscribeDrafts,
  writeDrafts,
} from '@/lib/build-code-drafts';
import {
  getTokenServerSnapshot,
  getTokenSnapshot,
  subscribeToken,
  writeToken,
} from '@/lib/builds-token';
import { copyText } from '@/lib/clipboard';
import { formatPriceWan, formatTodayDate } from '@/lib/format';
import { buildWeaponGroups } from '@/lib/weapon-picker';
import { normalizeWeaponName, shortWeaponName } from '@/lib/weapon-name';
import type {
  BuildCodeRecord,
  BuildCodeWriteResult,
  BuildScenario,
  BuildWeaponOption,
} from '@/types/build-code';

/** 改枪码尾段格式：游戏生成的编码为 12–32 位字母数字 */
const CODE_PATTERN = /^[0-9A-Za-z]{12,32}$/;

/** 表单控件统一样式：内距与自绘触发器（PickerTrigger md）保持一致，避免输入框与下拉/弹窗触发器差 3px 高 */
const INPUT_CLASS =
  'w-full rounded border border-edge bg-bg px-3 py-1.5 text-[14px] text-main outline-none transition-colors placeholder:text-muted/60 focus:border-accent';

/** 改枪码解析结果 */
interface ParsedBuildCode {
  /** 自动识别到的武器，未识别为 null */
  weapon: BuildWeaponOption | null;
  /** 从代码中段识别到的场景，未识别为 null */
  scenario: BuildScenario | null;
  /** 编码尾段（不含枪名与场景前缀） */
  suffix: string;
  /** 是否包含「枪名-场景-编码」完整前缀 */
  hasPrefix: boolean;
  /** 尾段字符是否合法 */
  validSuffix: boolean;
}

/**
 * 按枪名匹配武器选项
 * @param name - 记录 / 改枪码里的枪名（完整名、简称或近似写法）
 * @param weapons - 武器选项
 * @returns 命中的武器；未匹配返回 null
 * @description 归一后为空时不做事先包含匹配，否则空串会命中第一把武器
 */
function matchWeapon(name: string, weapons: BuildWeaponOption[]): BuildWeaponOption | null {
  const key = normalizeWeaponName(name);
  if (!key) return null;
  return (
    weapons.find((item) => normalizeWeaponName(item.name) === key) ??
    weapons.find((item) => normalizeWeaponName(item.shortName) === key) ??
    weapons.find((item) => normalizeWeaponName(item.name).includes(key)) ??
    null
  );
}

/**
 * 从改枪码中解析武器 / 场景 / 编码
 * @description 枪名本身可能带连字符（ASh-12、FS-12），因此从右往左取两段：
 *              最后一段是编码、倒数第二段是场景、其余全部是枪名
 * @param raw - 用户粘贴的原始文本
 * @param weapons - 武器下拉数据
 * @returns 解析结果；格式不完整时 weapon / scenario 为 null
 */
function parseBuildCode(raw: string, weapons: BuildWeaponOption[]): ParsedBuildCode {
  const text = raw.trim().replace(/[－–—]/g, '-');
  const segments = text.split('-').map((segment) => segment.trim()).filter(Boolean);

  if (segments.length < 3) {
    return {
      weapon: null,
      scenario: null,
      suffix: text,
      hasPrefix: false,
      validSuffix: CODE_PATTERN.test(text),
    };
  }

  const suffix = segments[segments.length - 1];
  const scenarioText = segments[segments.length - 2];
  const weaponText = segments.slice(0, -2).join('-');
  const weapon = matchWeapon(weaponText, weapons);

  const scenario: BuildScenario | null = scenarioText.includes('烽火')
    ? 'firestorm'
    : scenarioText.includes('全面')
      ? 'allout'
      : null;

  return { weapon, scenario, suffix, hasPrefix: true, validSuffix: CODE_PATTERN.test(suffix) };
}

/**
 * 生成记录 id：方案名（或枪名）+ 日期，冲突时由调用方追加序号
 * @param weaponName - 枪名
 * @param title - 方案名，可空
 * @param date - 录入日期
 * @returns 形如 `腾龙-23-万稳压版-2026-11-27` 的 id
 */
function buildRecordId(weaponName: string, title: string, date: string): string {
  const base = (title || shortWeaponName(weaponName))
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${base || 'build'}-${date}`;
}

/**
 * 从方案名里提取改装总价（单位「万」）
 * @description 方案名常见「23万」「23w」写法，录入时据此自动带出总价，省去重复输入；
 *              只认带「万 / w」后缀的数字，避免把枪名（M4A1、K416）里的数字误判成价格
 * @param title - 方案名
 * @returns 万元字符串（至多 4 位整数 + 1 位小数）；识别不到或明显不是价格时返回 null
 */
function parseTitlePriceWan(title: string): string | null {
  const matched = /(\d+(?:\.\d+)?)\s*(?:万|w|W)/.exec(title);
  if (!matched) return null;

  const wan = Number(matched[1]);
  // 总价输入框只容纳 4 位整数（上限 9999 万），更长或非正数视为描述性数字，不当成价格
  if (!Number.isFinite(wan) || wan <= 0 || wan >= 10000) return null;

  const decimalPart = matched[1].split('.')[1] ?? '';
  return decimalPart ? `${Math.trunc(wan)}.${decimalPart.slice(0, 1)}` : String(wan);
}

/**
 * 把库内的哈夫币总价还原成「万」输入值
 * @param price - 记录里的改装总价（哈夫币）
 * @returns 万元字符串；缺省、非法或为 0 时返回空串
 * @description 编辑预填专用：录入框最多 4 位整数 + 1 位小数，这里按同一口径裁剪
 */
function priceToWanInput(price?: number | null): string {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return '';
  const wan = price / 10000;
  if (!Number.isFinite(wan)) return '';
  const text = Number.isInteger(wan) ? String(wan) : wan.toFixed(1);
  return text === '0' ? '' : text;
}

/**
 * 下载文本文件
 * @param filename - 文件名
 * @param content - 文件内容
 */
function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // 点击后立即释放会让 Safari / 旧版 Firefox 中断正在进行的下载，延后回收地址
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 表单字段外壳
 * @param props.label - 字段名
 * @param props.hint - 右侧补充说明
 * @param props.required - 是否必填（显示红色星号）
 * @param props.children - 控件
 */
function Field({
  label,
  hint,
  required,
  children,
}: {
  label: string;
  hint?: string;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 flex items-baseline gap-1 text-[12px] text-muted">
        {label}
        {required && (
          <span className="text-danger" aria-hidden="true">
            *
          </span>
        )}
        {hint && <span className="text-[12px] text-muted/85">{hint}</span>}
      </span>
      {children}
    </label>
  );
}

/** BuildCodeEditor 组件入参 */
interface BuildCodeEditorProps {
  /** 数据库全部武器，供下拉与预览使用 */
  weapons: BuildWeaponOption[];
  /** 数据文件已有记录，导出时与之合并 */
  existing: BuildCodeRecord[];
  /** 默认录入日期（由服务端传入，避免客户端时区导致水合不一致） */
  defaultDate: string;
  /**
   * 是否嵌入侧边抽屉
   * @default false
   * @description 为 true 时隐藏「返回改枪码列表」链接（抽屉自带关闭按钮，返回链接会造成双出口）
   */
  embedded?: boolean;
  /**
   * 待编辑的已有记录
   * @default null
   * @description 传入时切换为编辑态：预填全部字段、id 保持不变、提交走 PUT；
   *              缺省为新建录入，走 POST 并自动分配 id
   */
  initial?: BuildCodeRecord | null;
  /**
   * 编辑预填的武器 id（由列表卡片解析后传入）
   * @default ''
   * @description 记录里的 weapon 可能是玩家别名，编辑器自身的名称匹配覆盖不全；
   *              优先使用展示层已解析的 id，缺失时才回退到名称匹配
   */
  initialWeaponId?: string;
  /**
   * 编辑保存成功后的回调
   * @description 由抽屉调用方负责关闭抽屉与提示；新建入库不触发
   */
  onSaved?: (message: string) => void;
}

export default function BuildCodeEditor({
  weapons,
  existing,
  defaultDate,
  embedded = false,
  initial = null,
  initialWeaponId = '',
  onSaved,
}: BuildCodeEditorProps) {
  /** 是否编辑已有记录（决定预填、id 策略与提交方法） */
  const editing = initial !== null;
  const [code, setCode] = useState(initial?.code ?? '');
  const [weaponId, setWeaponId] = useState(() => {
    if (!initial) return '';
    // 卡片已按别名解析出武器时直接用它的 id，避免别名（如「维克托」）无法预填
    if (initialWeaponId && weapons.some((weapon) => weapon.id === initialWeaponId)) {
      return initialWeaponId;
    }
    return matchWeapon(initial.weapon, weapons)?.id ?? '';
  });
  /** 枪械选择弹窗是否打开（与列表页筛选共用同一个双栏组件） */
  const [weaponPickerOpen, setWeaponPickerOpen] = useState(false);
  const [scenario, setScenario] = useState<BuildScenario>(initial?.scenario ?? 'firestorm');
  const [title, setTitle] = useState(initial?.title ?? '');
  /** 改装总价输入值，单位「万哈夫币」——入库前统一乘 10000 还原为哈夫币 */
  const [price, setPrice] = useState(() => priceToWanInput(initial?.price));
  /** 总价是否由方案名自动带出：用户手动改过之后不再覆盖，避免打字时被回写 */
  const priceAutoRef = useRef(false);
  /** 用户是否手动改过总价：编辑时未改价要沿用库内原值，避免一位小数精度把零头抹掉 */
  const [priceDirty, setPriceDirty] = useState(false);
  const [note, setNote] = useState(initial?.note ?? '');
  /** 已选方案标签（预置词 + 自定义） */
  const [tags, setTags] = useState<string[]>(initial?.tags ?? []);
  /** 自定义标签输入框内容 */
  const [tagInput, setTagInput] = useState('');
  const [createdAt, setCreatedAt] = useState(initial?.createdAt?.trim() || defaultDate);
  const [featured, setFeatured] = useState(initial?.featured === true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  /** 是否正在提交入库请求（提交期间禁用按钮，避免重复写入） */
  const [submitting, setSubmitting] = useState(false);
  /** 用户是否手动改过录入日期：挂载后按本机时区校准默认日期时不能覆盖用户的选择 */
  const dateTouchedRef = useRef(editing);

  const router = useRouter();
  /** 最近一次复制成功的目标（记录 id 或 'merged'），用于按钮文字反馈 */
  const [copiedKey, setCopiedKey] = useState('');
  /** 「已复制」提示的定时器：抽屉随时会被关闭，卸载时必须清掉，避免组件消失后仍在计时 */
  const copyTimerRef = useRef<number | null>(null);

  // 本机草稿走外部存储订阅：水合前返回空快照，挂载后自动切换为 localStorage 内容
  const drafts = useSyncExternalStore(
    subscribeDrafts,
    getDraftsSnapshot,
    getDraftsServerSnapshot
  );
  // 入库口令同样走外部存储订阅：水合前是空串，挂载后自动取回本机记住的口令
  const token = useSyncExternalStore(
    subscribeToken,
    getTokenSnapshot,
    getTokenServerSnapshot
  );

  const parsed = useMemo(() => parseBuildCode(code, weapons), [code, weapons]);
  const selectedWeapon = useMemo(
    () => weapons.find((weapon) => weapon.id === weaponId) ?? null,
    [weapons, weaponId]
  );
  /** 枪械弹窗的分组数据：与列表页筛选用同一份整理口径（分类顺序、去重、中文排序） */
  const weaponGroups = useMemo(() => buildWeaponGroups(weapons), [weapons]);

  /** 关闭枪械弹窗（放弃未确认的选择） */
  const closeWeaponPicker = useCallback(() => setWeaponPickerOpen(false), []);

  /** 确认枪械：弹窗回传展示名，映射回武器 id（图鉴枪名在各表内唯一） */
  const applyWeapon = useCallback(
    (name: string) => {
      const weapon = weapons.find((item) => item.name === name);
      if (weapon) setWeaponId(weapon.id);
      setWeaponPickerOpen(false);
    },
    [weapons]
  );
  /**
   * 改装总价（已校验，单位为哈夫币）
   * @description 录入框以「万」为单位，这里乘 10000 还原，并取整消除浮点误差（25.8 万 → 258000）；
   *              录入、预览、导出三处共用同一份口径，避免各写一套判断
   */
  const priceValue = useMemo(() => {
    if (!price.trim()) return null;
    const wan = Number(price);
    if (!Number.isFinite(wan) || wan < 0) return null;
    return Math.round(wan * 10000);
  }, [price]);

  /**
   * 改装总价输入处理
   * @description 单位是「万」，只保留数字与至多一位小数，整体不超过 6 个字符；
   *              过滤输入法、粘贴带入的字母/符号，避免非法值写进输入框
   * @param raw - 输入框原始字符串
   */
  const handlePriceChange = (raw: string) => {
    priceAutoRef.current = false;
    setPriceDirty(true);
    const cleaned = raw.replace(/[^\d.]/g, '');
    const [intRaw = '', ...rest] = cleaned.split('.');
    // 小数位只保留一位，多余的小数点与数字一并丢弃
    const decimal = rest.join('').replace(/\./g, '').slice(0, 1);
    const intPart = intRaw.slice(0, 6);
    if (!decimal) {
      // 没有小数位时：整数位不超过 4 位才保留末尾小数点（如「1234.」）以便继续输入；
      // 5-6 位时丢弃小数点，否则会按 4 位上限截断，把刚输入的整数位直接吞掉
      setPrice(intPart.length <= 4 ? `${intPart}${rest.length > 0 ? '.' : ''}` : intPart);
      return;
    }
    // 整数位随小数点收窄，保证整体不超过 6 个字符
    setPrice(`${intPart.slice(0, 4)}.${decimal}`);
  };

  /**
   * 改装总价失焦清理
   * @description 末尾残留的孤立小数点（如只输入了「.」）无法转成数字，
   *              失焦时去掉，避免输入框有内容、预览却显示空值
   */
  const handlePriceBlur = () => {
    setPrice((current) => current.replace(/\.$/, ''));
  };

  /**
   * 方案名输入处理
   * @description 方案名里常带「23万」这类总价，边输入边同步到改装总价；
   *              用户已手动填过价格时不覆盖，方案名里的金额被删掉时撤掉自动带出的值
   * @param value - 输入框原始字符串
   */
  const handleTitleChange = (value: string) => {
    setTitle(value);
    // 已有手动填写的价格：保持用户输入，不被方案名改写
    if (!priceAutoRef.current && price.trim()) return;

    const wan = parseTitlePriceWan(value);
    if (wan !== null) {
      priceAutoRef.current = true;
      setPrice(wan);
      return;
    }
    // 方案名中已无金额：清掉此前自动带出的总价，避免留下过期数字
    if (priceAutoRef.current) {
      priceAutoRef.current = false;
      setPrice('');
    }
  };

  /** 输入改枪码时自动带出武器与场景（用户仍可手动改选） */
  const handleCodeChange = (value: string) => {
    setCode(value);
    setError('');
    const next = parseBuildCode(value, weapons);
    if (next.weapon) setWeaponId(next.weapon.id);
    if (next.scenario) setScenario(next.scenario);
  };

  /** 标签候选：预置词 + 已选的自定义标签（自定义项也要在列表里才能取消） */
  const tagOptions = useMemo(() => {
    const presets = BUILD_TAG_OPTIONS.map((option) => option.label);
    return [...presets, ...tags.filter((tag) => !presets.includes(tag))];
  }, [tags]);

  /** 点选 / 取消标签；已达上限时给出提示，不静默丢弃点击 */
  const toggleTag = (tag: string) => {
    if (tags.includes(tag)) {
      setTags(tags.filter((item) => item !== tag));
      setError('');
      return;
    }
    if (tags.length >= BUILD_TAG_LIMIT) {
      setError(`标签最多 ${BUILD_TAG_LIMIT} 个，请先取消一个再选`);
      return;
    }
    setTags([...tags, tag]);
    setError('');
  };

  /** 添加自定义标签：超长截断、重复忽略 */
  const addTag = () => {
    const value = tagInput.trim().slice(0, BUILD_TAG_MAX_LENGTH);
    setTagInput('');
    if (!value || tags.includes(value)) return;
    if (tags.length >= BUILD_TAG_LIMIT) {
      setError(`标签最多 ${BUILD_TAG_LIMIT} 个，请先取消一个再选`);
      return;
    }
    setTags([...tags, value]);
    setError('');
  };

  /**
   * 组装当前表单对应的记录
   * @returns 记录对象；缺少枪械或编码不合法时返回 null
   */
  const composeRecord = useCallback((): BuildCodeRecord | null => {
    if (!selectedWeapon) return null;
    const suffix = parsed.suffix;
    if (!CODE_PATTERN.test(suffix)) return null;

    // 只有编码尾段时按「枪名-场景-编码」补全前缀，避免用户漏拷前缀导入失败
    const scenarioLabel = BUILD_SCENARIOS.find((item) => item.value === scenario)?.label ?? '烽火地带';
    const finalCode = parsed.hasPrefix
      ? code.trim().replace(/[－–—]/g, '-')
      : `${shortWeaponName(selectedWeapon.name)}-${scenarioLabel}-${suffix}`;

    // 编辑且用户没动过总价时沿用库内原值：输入框只保留一位小数（千位精度），
    // 直接把 23550 这类价格回写会变成 24000，仅改备注也会误改价格
    const effectivePrice =
      initial && !priceDirty && typeof initial.price === 'number' && Number.isFinite(initial.price)
        ? initial.price
        : priceValue;

    return {
      // 编辑时沿用原 id：方案名 / 日期改动只更新字段，卡片 key 与分享锚点保持稳定
      id: initial?.id ?? buildRecordId(selectedWeapon.name, title, createdAt),
      ...(title.trim() ? { title: title.trim() } : {}),
      weapon: selectedWeapon.name,
      scenario,
      ...(effectivePrice !== null ? { price: effectivePrice } : {}),
      ...(createdAt ? { createdAt } : {}),
      ...(featured ? { featured: true } : {}),
      ...(note.trim() ? { note: note.trim() } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      code: finalCode,
    };
  }, [
    initial,
    priceDirty,
    selectedWeapon,
    parsed.suffix,
    parsed.hasPrefix,
    code,
    scenario,
    priceValue,
    title,
    createdAt,
    featured,
    note,
    tags,
  ]);

  const previewRecord = useMemo(() => composeRecord(), [composeRecord]);

  /** 复位表单：保留录入日期与已选枪械，方便同一天、同一把枪连续录入多套方案 */
  const resetForm = () => {
    setCode('');
    setTitle('');
    setPrice('');
    priceAutoRef.current = false;
    setPriceDirty(false);
    setNote('');
    setTags([]);
    setTagInput('');
    setFeatured(false);
  };

  /**
   * 提交前校验
   * @returns 通过时返回待提交记录；不通过返回 null，并已写好错误提示
   * @description 存草稿与直接入库共用，避免两处校验口径不一致
   */
  const checkBeforeSubmit = (): BuildCodeRecord | null => {
    if (!code.trim()) {
      setError('请先粘贴游戏内复制的改枪码');
      return null;
    }
    if (!parsed.validSuffix) {
      setError('编码格式不正确：尾段应为 12–32 位字母数字，请确认复制完整（含结尾字符）');
      return null;
    }
    if (!selectedWeapon) {
      setError('请选择对应的枪械');
      return null;
    }
    // previewRecord 由同一 composeRecord 派生，直接复用，避免提交时再组装一次
    if (!previewRecord) {
      setError('记录不完整，请检查枪械与改枪码');
      return null;
    }
    return previewRecord;
  };

  /** 保存草稿：同 id 时自动追加序号，避免本地草稿互相覆盖 */
  const handleSave = () => {
    setNotice('');
    const record = checkBeforeSubmit();
    if (!record) return;

    const usedIds = new Set([...existing, ...drafts].map((item) => item.id));
    let id = record.id;
    let index = 2;
    while (usedIds.has(id)) {
      id = `${record.id}-${index}`;
      index += 1;
    }

    const next = [...drafts, { ...record, id }];
    writeDrafts(next);
    setError('');
    setNotice(`已存入本地草稿：${record.title ?? shortWeaponName(record.weapon)}（共 ${next.length} 条）`);
    resetForm();
  };

  /**
   * 入库 / 保存修改：把当前记录写入站点数据库（data/builds.db）
   * @description 新建走 POST（服务端分配 id），编辑走 PUT（id 不变）；
   *              成功后服务端已 revalidatePath('/builds')，这里再 router.refresh() 让当前页面数据同步；
   *              用命令式 fetch 而不是 Server Action，是为了把 401 / 404 / 409 等文案直接回显到表单
   */
  const handleSubmit = async () => {
    setNotice('');
    const record = checkBeforeSubmit();
    if (!record) return;
    if (!token.trim()) {
      setError('请先填写入库口令（服务端环境变量 BUILDS_WRITE_TOKEN）');
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/builds', {
        method: editing ? 'PUT' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify(record),
      });
      const result = (await response.json()) as BuildCodeWriteResult;
      const label = record.title ?? shortWeaponName(record.weapon);

      if (!result.success) {
        setError(result.message || (editing ? '保存失败，请稍后重试' : '入库失败，请稍后重试'));
        return;
      }

      setError('');
      router.refresh();

      if (editing) {
        // 抽屉由调用方关闭，这里把提示文案一并带出去，避免关闭后看不到反馈
        onSaved?.(`修改成功：${label}，列表已刷新`);
        return;
      }

      setNotice(`已入库：${label}，列表已刷新`);
      resetForm();
    } catch (error) {
      console.warn(editing ? '[build-code-editor] 保存请求失败' : '[build-code-editor] 入库请求失败', error);
      setError(
        editing
          ? '保存失败：网络异常或服务未启动，请稍后重试'
          : '入库失败：网络异常或服务未启动，请稍后重试'
      );
    } finally {
      setSubmitting(false);
    }
  };

  /** 清空表单（连标签与提示一起复位） */
  const handleReset = () => {
    setCode('');
    setWeaponId('');
    setScenario('firestorm');
    setTitle('');
    setPrice('');
    priceAutoRef.current = false;
    setPriceDirty(false);
    setNote('');
    setTags([]);
    setTagInput('');
    setFeatured(false);
    setError('');
    setNotice('');
  };

  /**
   * 复制一条记录的 JSON
   * @param record - 待复制记录
   * @param key - 反馈用的标识
   */
  const copyRecord = async (record: BuildCodeRecord, key: string) => {
    const ok = await copyText(JSON.stringify(record, null, 2));
    if (!ok) {
      setError('复制失败，请手动选择 JSON 文本');
      return;
    }
    setCopiedKey(key);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(''), 1600);
  };

  // 卸载清理：抽屉关闭时把未到期的复制反馈定时器一并回收
  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    },
    []
  );

  // 录入日期按本机时区校准：列表页是 ISR（revalidate 60s），服务端生成的 defaultDate
  // 会固化在 HTML 里，跨零点后页面未被重新生成时仍是昨天，直接用会把记录录成错误日期
  useEffect(() => {
    if (dateTouchedRef.current) return;
    setCreatedAt(formatTodayDate());
  }, []);

  /** 删除指定草稿 */
  const removeDraft = (id: string) => {
    const next = drafts.filter((item) => item.id !== id);
    writeDrafts(next);
  };

  /** 下载合并后的数据文件（已有记录 + 本地草稿） */
  const handleDownload = () => {
    const file = { updatedAt: defaultDate, items: [...existing, ...drafts] };
    downloadTextFile('build-codes.json', `${JSON.stringify(file, null, 2)}\n`);
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        {/* ============ 表单 ============ */}
        <section className="tac-panel tac-panel-plain rounded-lg p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-[13px] font-semibold text-accent">
              <span className="h-3.5 w-[3px] rounded-sm bg-accent" aria-hidden="true" />
              {editing ? '编辑信息' : '录入信息'}
              {editing && (
                <span className="rounded border border-accent/40 bg-accent/10 px-1.5 py-0.5 text-[11px] font-normal text-accent">
                  编辑中
                </span>
              )}
            </h2>
            {!embedded && (
              <Link href="/builds" className="text-[12px] text-muted transition-colors hover:text-accent">
                返回改枪码列表
              </Link>
            )}
          </div>

          <div className="mt-3 space-y-3">
            <Field label="改枪码" required hint="粘贴游戏内复制的整串代码，可自动识别枪械与场景">
              <textarea
                value={code}
                onChange={(event) => handleCodeChange(event.target.value)}
                rows={2}
                spellCheck={false}
                placeholder="腾龙突击步枪-烽火地带-6GFL1T405DJM2O0M5J12S"
                className={`${INPUT_CLASS} num resize-y`}
              />
            </Field>

            {code.trim() && (
              <p className={`text-[12px] ${parsed.validSuffix ? 'text-muted' : 'text-danger'}`}>
                {parsed.weapon ? `已识别：${parsed.weapon.name}` : '未自动识别枪械，请在下方手动选择'}
                {parsed.scenario ? ` · ${buildScenarioLabel(parsed.scenario)}` : ''}
                {!parsed.validSuffix && ' · 编码尾段格式可疑（应为 12–32 位字母数字）'}
              </p>
            )}

            {/* 表单分两段：先粘码（单字段），再填方案信息；细线 + 小节标题避免 7 个输入框平铺、节奏发闷 */}
            <div className="flex items-center gap-2 border-t border-edge/40 pt-3">
              <span className="text-[12px] tracking-[0.18em] text-muted/80">方案信息</span>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="枪械" required>
                {/* 枪械数量多（69 把），平铺下拉太长：与列表页筛选共用「分类 → 武器」双栏弹窗 */}
                <PickerTrigger
                  label={selectedWeapon ? `枪械，当前 ${selectedWeapon.name}` : '枪械，未选择'}
                  text={selectedWeapon?.name ?? '请选择枪械'}
                  isPlaceholder={!selectedWeapon}
                  expanded={weaponPickerOpen}
                  size="md"
                  onClick={() => setWeaponPickerOpen(true)}
                />
              </Field>

              <Field label="场景" required>
                <FilterDropdown
                  label="场景"
                  value={scenario}
                  onChange={(value) => setScenario(value as BuildScenario)}
                  options={BUILD_SCENARIOS}
                  size="md"
                />
              </Field>

              <Field label="方案名" hint="留空则用枪械简称">
                <input
                  value={title}
                  onChange={(event) => handleTitleChange(event.target.value)}
                  placeholder="如：全距离稳压版"
                  className={INPUT_CLASS}
                />
              </Field>

              <Field label="改装总价" hint="留空；方案名含「23万」会自动带出">
                {/* 单位「万」内嵌在输入框右侧；用 text 而非 number——number 会带上下步进箭头，
                    且滚轮误触会改值，录入总价时容易手滑 */}
                <div className="relative">
                  <input
                    inputMode="decimal"
                    value={price}
                    onChange={(event) => handlePriceChange(event.target.value)}
                    onBlur={handlePriceBlur}
                    placeholder="如：23"
                    aria-label="改装总价（万哈夫币）"
                    className={`${INPUT_CLASS} num pr-9`}
                  />
                  <span
                    className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[13px] text-muted"
                    aria-hidden="true"
                  >
                    万
                  </span>
                </div>
              </Field>

              <Field label="录入日期">
                <input
                  type="date"
                  value={createdAt}
                  onChange={(event) => {
                    dateTouchedRef.current = true;
                    setCreatedAt(event.target.value);
                  }}
                  className={`${INPUT_CLASS} num`}
                />
              </Field>
            </div>

            <Field label="备注" hint="选填，手感 / 适用距离 / 配件要点">
              <textarea
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={2}
                className={`${INPUT_CLASS} resize-y`}
              />
            </Field>

            {/* 方案标签：预置词点选 + 自定义输入。不用 Field 包裹——Field 是 label，
                点内部按钮会同时触发 label 对首个可聚焦控件的转发，导致误聚焦 */}
            <div role="group" aria-label="方案标签">
              <span className="mb-1.5 flex items-baseline gap-1 text-[12px] text-muted">
                方案标签
                <span className="text-[12px] text-muted/85">
                  选填，最多 {BUILD_TAG_LIMIT} 个，展示在方案卡片上
                </span>
                {tags.length > 0 && (
                  <span className="num text-[12px] text-accent">
                    {tags.length}/{BUILD_TAG_LIMIT}
                  </span>
                )}
              </span>

              <div className="flex flex-wrap gap-1.5">
                {tagOptions.map((tag) => {
                  const active = tags.includes(tag);
                  return (
                    <button
                      key={tag}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleTag(tag)}
                      className={`${BUILD_TAG_BASE_CLASS} ${BUILD_TAG_PICKER_CLASS} transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 ${
                        active
                          ? `${getBuildTagClass(tag)} hover:opacity-85`
                          : 'border-edge bg-bg text-muted hover:border-accent/60 hover:text-accent'
                      }`}
                    >
                      {tag}
                    </button>
                  );
                })}
              </div>

              {/* 自定义标签：输入框与「添加」拼成一个分段控件——直接复用 INPUT_CLASS 时
                  输入框的 w-full 会把按钮挤出容器右缘（窄屏尤其明显），且 42px 的空输入框
                  与上方 12px 标签胶囊节奏不搭，这里改用紧凑高度并让两者共用边框 */}
              <div className="mt-2 flex items-stretch">
                <input
                  value={tagInput}
                  onChange={(event) => setTagInput(event.target.value)}
                  onKeyDown={(event) => {
                    // 回车提交：表单没有 form 元素，需手动阻止默认行为
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      addTag();
                    }
                  }}
                  maxLength={BUILD_TAG_MAX_LENGTH}
                  placeholder="自定义标签，回车添加"
                  aria-label="自定义方案标签"
                  className="min-w-0 flex-1 rounded-l border border-r-0 border-edge bg-bg px-3 py-1.5 text-[14px] text-main outline-none transition-colors placeholder:text-muted/60 focus:border-accent"
                />
                <button
                  type="button"
                  onClick={addTag}
                  disabled={!tagInput.trim()}
                  className="shrink-0 rounded-r border border-edge px-3.5 text-[14px] text-muted transition-colors hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent/60 disabled:cursor-not-allowed disabled:text-muted/40 disabled:hover:border-edge disabled:hover:text-muted/40"
                >
                  添加
                </button>
              </div>
            </div>

            <label className="flex items-center gap-2 text-[12px] text-muted">
              <input
                type="checkbox"
                checked={featured}
                onChange={(event) => setFeatured(event.target.checked)}
                className="h-4 w-4 accent-accent"
              />
              标记为站内推荐（卡片标题前显示 ★）
            </label>

            {/* 入库口令：只做一次校验并记在本机；服务端未配置环境变量时接口会直接拒绝写入 */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <label className="flex min-w-0 flex-1 items-center gap-2 text-[12px] text-muted">
                <span className="shrink-0">入库口令</span>
                <input
                  type="password"
                  value={token}
                  onChange={(event) => {
                    writeToken(event.target.value);
                    setError('');
                  }}
                  placeholder="服务端 BUILDS_WRITE_TOKEN"
                  autoComplete="off"
                  aria-label="入库口令"
                  className={`${INPUT_CLASS} num max-w-[280px]`}
                />
              </label>
              <span className="text-[12px] text-muted/85">仅用于写入校验，会记在本机浏览器</span>
            </div>

            {error && <p className="text-[12px] text-danger">{error}</p>}
            {notice && <p className="text-[12px] text-t2">{notice}</p>}

            {/* 抽屉内把操作条吸在底部：长表单滚到哪里都能直接保存，不必回滚到末尾 */}
            <div
              className={`flex flex-wrap gap-2 border-t border-edge/60 pt-3 ${
                embedded ? 'sticky bottom-0 -mb-4 bg-panel/95 pb-4 backdrop-blur' : ''
              }`}
            >
              <button
                type="button"
                onClick={handleSubmit}
                disabled={submitting}
                className="rounded bg-accent px-4 py-2 text-[13px] font-semibold text-[color:var(--on-accent)] transition-colors hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {submitting ? (editing ? '保存中…' : '入库中…') : editing ? '保存修改' : '直接入库'}
              </button>
              {!editing && (
                <button
                  type="button"
                  onClick={handleSave}
                  className="rounded border border-edge px-3.5 py-2 text-[13px] text-muted transition-colors hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
                >
                  存为本地草稿
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  if (previewRecord) void copyRecord(previewRecord, 'preview');
                }}
                disabled={!previewRecord}
                className="flex items-center gap-1.5 rounded border border-edge px-3.5 py-2 text-[13px] text-muted transition-colors hover:border-accent hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
              >
                <IconCopy className="h-4 w-4" />
                {copiedKey === 'preview' ? '已复制' : '复制本条 JSON'}
              </button>
              <button
                type="button"
                onClick={handleReset}
                className="rounded border border-edge px-3.5 py-2 text-[13px] text-muted transition-colors hover:border-danger/60 hover:text-danger"
              >
                清空表单
              </button>
            </div>
          </div>
        </section>

        {/* ============ 预览 + 导出 ============ */}
        <aside className="space-y-4">
          <section className="tac-panel tac-panel-plain rounded-lg p-4">
            <h2 className="flex items-center gap-2 text-[13px] font-semibold text-accent">
              <span className="h-3.5 w-[3px] rounded-sm bg-accent" aria-hidden="true" />
              卡片预览
            </h2>
            <div className="mt-3 overflow-hidden rounded-md border border-edge/60">
              <div className="thumb-bg flex h-[108px] items-center justify-center bg-thumb-slot px-4">
                <SmartImage
                  src={selectedWeapon?.image ?? ''}
                  alt={selectedWeapon?.name ?? '未选择枪械'}
                  className="weapon-img max-h-[88%] max-w-full object-contain"
                  fallback={
                    <span className="flex items-center justify-center text-muted/30">
                      <IconRifle className="h-10 w-10" />
                    </span>
                  }
                />
              </div>

              <div className="px-3.5 pb-2 pt-2.5">
                <div className="flex items-start justify-between gap-2">
                  <p className="min-w-0 truncate text-[15px] font-semibold leading-snug tracking-wide">
                    {featured && <span className="mr-1 text-t5">★</span>}
                    {title.trim() || selectedWeapon?.shortName || '未命名方案'}
                  </p>
                  <span className="num shrink-0 pt-0.5 text-[15px] font-bold leading-none text-main">
                    {priceValue === null ? (
                      <span className="text-[12px] font-normal text-muted/85">待补充</span>
                    ) : (
                      formatPriceWan(priceValue)
                    )}
                  </span>
                </div>
                <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[12px] text-muted">
                  <span className="truncate">{selectedWeapon?.name ?? '未选择枪械'}</span>
                  {selectedWeapon && (
                    <span className="num rounded bg-accent/10 px-1 py-px text-accent">
                      {selectedWeapon.caliber}
                    </span>
                  )}
                  <span className="num ml-auto shrink-0 text-[12px] text-muted/75">
                    {buildScenarioLabel(scenario)}
                  </span>
                </p>
                {/* 标签实时回显：与列表卡片同一套配色与字号，录入时就能确认最终效果 */}
                {tags.length > 0 && (
                  <ul className="mt-1.5 flex flex-wrap gap-1.5">
                    {tags.map((tag) => (
                      <li
                        key={tag}
                        className={`${BUILD_TAG_BASE_CLASS} ${BUILD_TAG_CARD_CLASS} ${getBuildTagClass(tag)}`}
                      >
                        {tag}
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* 底部操作行：与真实卡片同样的「代码 + 复制」排布；复制接真实动作，
                  与底部「复制本条 JSON」写出的内容一致（key 独立，反馈互不干扰） */}
              <div className="flex items-center gap-2 border-t border-edge/40 bg-accent/10 px-3.5 py-2">
                <span className="num min-w-0 flex-1 select-all break-all text-[12px] leading-relaxed text-main/80">
                  {code.trim() || '改枪码将显示在这里'}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (previewRecord) void copyRecord(previewRecord, 'preview-card');
                  }}
                  disabled={!previewRecord}
                  aria-label="复制当前预览记录的 JSON"
                  className="flex shrink-0 items-center gap-1 rounded border border-accent bg-accent px-2 py-1 text-[12px] font-medium leading-none text-[color:var(--on-accent)] transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <IconCopy className="h-3.5 w-3.5" />
                  {copiedKey === 'preview-card' ? '已复制' : '复制'}
                </button>
              </div>
            </div>

            <p className="mt-2 text-[12px] leading-relaxed text-muted/85">
              预览即最终卡片效果：价格按「万」展示，标签配色与列表页一致。
            </p>
          </section>

          <section className="tac-panel tac-panel-plain rounded-lg p-4">
            <h2 className="flex items-center gap-2 text-[13px] font-semibold text-accent">
              <span className="h-3.5 w-[3px] rounded-sm bg-accent" aria-hidden="true" />
              导出到数据文件
            </h2>
            <p className="mt-2 text-[12px] leading-relaxed text-muted">
              入库数据存在运行时数据库
              <code className="num mx-1 rounded border border-edge bg-panel-hi px-1.5 py-0.5 text-[12px] text-main">
                data/builds.db
              </code>
              （<code className="num text-[12px] text-main">constants/build-codes.json</code>
              仅作首次播种的种子）。下面导出的 JSON 是「已入库 + 本地草稿」的合并快照，用于备份或迁移。
            </p>
            <button
              type="button"
              onClick={handleDownload}
              className="mt-3 w-full rounded border border-accent/45 bg-accent/10 px-3 py-2 text-[13px] font-medium text-accent transition-colors hover:bg-accent/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50"
            >
              下载合并后的 JSON（已收录 {existing.length} + 草稿 {drafts.length}）
            </button>
            <p className="mt-2 text-[12px] leading-relaxed text-muted/85">
              注意：导出文件的 updatedAt 取今天，仅作备份，不会自动回写数据库。
            </p>
          </section>
        </aside>
      </div>

      {/* ============ 本地草稿 ============ */}
      <section className="tac-panel tac-panel-plain rounded-lg p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-[13px] font-semibold text-accent">
            <span className="h-3.5 w-[3px] rounded-sm bg-accent" aria-hidden="true" />
            本地草稿
            <span className="num rounded border border-edge/70 bg-bg px-1.5 py-0.5 text-[12px] font-normal text-muted">
              {drafts.length}
            </span>
          </h2>
          {drafts.length > 0 && (
            <button
              type="button"
              onClick={() => writeDrafts([])}
              className="text-[12px] text-muted transition-colors hover:text-danger"
            >
              清空草稿
            </button>
          )}
        </div>

        {drafts.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-muted">
            暂无草稿。填写上方表单后点「保存为本地草稿」即可在这里排队。
          </p>
        ) : (
          <ul className="mt-2 divide-y divide-edge/50">
            {drafts.map((draft) => (
              <li key={draft.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[12px]">
                    {draft.title || shortWeaponName(draft.weapon)}
                    <span className="ml-1.5 text-muted">· {buildScenarioLabel(draft.scenario)}</span>
                  </p>
                  <p className="num truncate text-[12px] text-muted/80">{draft.code}</p>
                </div>
                <span className="num text-[12px] text-muted">
                  {typeof draft.price === 'number' ? formatPriceWan(draft.price) : '—'}
                </span>
                <button
                  type="button"
                  onClick={() => copyRecord(draft, draft.id)}
                  className="flex items-center gap-1 rounded border border-edge px-2.5 py-1.5 text-[12px] text-muted transition-colors hover:border-accent hover:text-accent"
                >
                  <IconCopy className="h-3.5 w-3.5" />
                  {copiedKey === draft.id ? '已复制' : 'JSON'}
                </button>
                <button
                  type="button"
                  onClick={() => removeDraft(draft.id)}
                  className="rounded border border-edge px-2.5 py-1.5 text-[12px] text-muted transition-colors hover:border-danger/60 hover:text-danger"
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 枪械选择弹窗：录入场景不提供「全部」武器项，未选武器时确认按钮禁用 */}
      {weaponPickerOpen && (
        <WeaponPickerDialog
          groups={weaponGroups}
          value={selectedWeapon?.name ?? ''}
          onClose={closeWeaponPicker}
          onConfirm={applyWeapon}
          allOption={false}
        />
      )}
    </div>
  );
}
