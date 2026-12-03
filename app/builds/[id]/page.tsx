/**
 * @page BuildDetail
 * @description 改枪码详情页（ISR）：展示单套方案的武器、场景、总价、标签、备注与完整代码，
 *              提供复制改枪码 / 分享链接，并列出同枪的其他方案；运行时新增的方案按需生成
 * @author gouxinjie
 * @created 2026-12-03
 */

import { cache } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import BuildCodeDetailActions from '@/components/commons/BuildCodeDetailActions';
import SectionTitle from '@/components/commons/SectionTitle';
import SmartImage from '@/components/commons/SmartImage';
import { IconRifle, IconWrench } from '@/components/commons/icons';
import {
  BUILD_TAG_BASE_CLASS,
  BUILD_TAG_CARD_CLASS,
  buildScenarioLabel,
  getBuildTagClass,
} from '@/constants/build-code';
import { SITE_URL } from '@/constants/site';
import { getBuildCodes } from '@/lib/build-codes';
import { formatDate, formatPriceWan } from '@/lib/format';
import { weaponDrawerHref } from '@/lib/weapon-link';
import type { BuildCodeView } from '@/types/build-code';

/** 与列表页保持一致的缓存策略：写入接口会显式失效，60 秒只是兜底 */
export const revalidate = 60;

/**
 * 方案列表读取缓存
 * @description generateStaticParams / generateMetadata / 页面主体共享同一次读取，
 *              避免每个方案都重复解析整张武器表（本函数内部会 getAllWeapons）
 */
const getBuildCodesCached = cache(getBuildCodes);

/**
 * 解码路由参数
 * @param raw - Next 传入的 id（中文 / 空格在静态路径里会以百分号编码形式出现）
 * @returns 解码后的方案 id；编码非法时回退原值，避免整页抛错
 */
function decodeBuildId(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * 预生成当前全部方案详情页
 * @returns 详情页路由参数；运行时新增的方案由 ISR 按需生成
 */
export function generateStaticParams(): { id: string }[] {
  return getBuildCodesCached().map((build) => ({ id: build.id }));
}

/**
 * 生成详情页元信息
 * @param props.params - 路由参数（含方案 id）
 * @returns 页面标题与描述；方案不存在时返回兜底标题
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const build = getBuildCodesCached().find((item) => item.id === decodeBuildId(id));
  if (!build) return { title: '改枪码详情' };

  const scenario = buildScenarioLabel(build.scenario);
  const price = build.price === null ? '' : `改装总价 ${formatPriceWan(build.price)}`;
  const tags = build.tags.join(' / ');
  const summary = [scenario, build.weaponName, price, tags].filter(Boolean).join(' · ');

  return {
    title: `${build.title} · ${build.weaponName}`,
    description: [
      `${summary}。`,
      build.note ? build.note.slice(0, 80) : '',
      '非官方玩家分享，版本更新后可能失效，以游戏内实测为准。',
    ]
      .filter(Boolean)
      .join(' '),
    alternates: { canonical: `/builds/${encodeURIComponent(build.id)}` },
  };
}

/**
 * 详情页主体
 * @param props.params - 路由参数（含方案 id）
 * @returns 方案详情；id 不存在时交给 404
 */
export default async function BuildDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const buildId = decodeBuildId(id);
  const builds = getBuildCodesCached();
  const build = builds.find((item) => item.id === buildId);
  if (!build) notFound();

  const scenario = buildScenarioLabel(build.scenario);
  const shareUrl = `${SITE_URL.replace(/\/$/, '')}/builds/${encodeURIComponent(build.id)}`;
  // 同枪方案：仍按库内顺序，取前 3 条，详情页之间互相导流
  const related: BuildCodeView[] = build.weapon
    ? builds.filter((item) => item.id !== build.id && item.weapon?.id === build.weapon?.id).slice(0, 3)
    : [];

  return (
    <article className="space-y-4 sm:space-y-5">
      {/* 面包屑：详情页不套全宽 Hero，与武器详情页保持同一层级表达 */}
      <nav aria-label="面包屑" className="flex items-center gap-1.5 text-[11px] text-muted">
        <Link
          href="/builds"
          className="rounded transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
        >
          改枪码
        </Link>
        <span aria-hidden="true" className="text-muted/50">
          /
        </span>
        <span className="truncate text-main/80">{build.title}</span>
      </nav>

      {/* 信息头：左图右文，沿用武器详情页的图槽与卡片层次 */}
      <header className="tac-panel tac-panel-plain overflow-hidden rounded-lg">
        <div className="flex flex-col sm:flex-row">
          <div className="thumb-bg flex items-center justify-center border-b border-edge/60 bg-bg/40 px-6 py-5 sm:w-[40%] sm:border-b-0 sm:border-r sm:px-8 sm:py-6">
            <SmartImage
              src={build.weapon?.image ?? ''}
              alt={build.weaponName}
              lazy={false}
              className="weapon-img max-h-[110px] w-full object-contain sm:max-h-[160px]"
              fallback={<IconRifle className="h-16 w-16 text-muted/25" />}
            />
          </div>

          <div className="flex min-w-0 flex-1 flex-col justify-center p-4 sm:p-5">
            <h1 className="text-lg font-bold tracking-wide sm:text-2xl">
              {build.featured && (
                <span className="mr-1 text-t5" aria-label="站内推荐">
                  ★
                </span>
              )}
              {build.title}
            </h1>

            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {build.weapon ? (
                <Link
                  href={weaponDrawerHref(build.weapon.id)}
                  className="rounded border border-edge/70 bg-bg/60 px-1.5 py-px text-[11px] text-muted transition-colors hover:border-accent/60 hover:text-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60 sm:text-xs"
                >
                  {build.weaponName}
                </Link>
              ) : (
                <span className="rounded border border-edge/70 bg-bg/60 px-1.5 py-px text-[11px] text-muted sm:text-xs">
                  {build.weaponName}
                </span>
              )}
              <span className="rounded bg-accent/10 px-1.5 py-px text-[11px] font-medium text-accent sm:text-xs">
                {scenario}
              </span>
              {build.weapon?.caliber && (
                <span className="num rounded bg-accent/10 px-1.5 py-px text-[11px] font-medium text-accent sm:text-xs">
                  {build.weapon.caliber}
                </span>
              )}
              {build.weapon?.category && (
                <span className="rounded border border-edge/70 bg-bg/60 px-1.5 py-px text-[11px] text-muted sm:text-xs">
                  {build.weapon.category}
                </span>
              )}
            </div>

            {/* 速览：总价 / 场景 / 录入日期；价格完整数字放 title，避免长数字挤掉布局 */}
            <dl className="num mt-4 grid grid-cols-3 gap-1.5">
              <div className="rounded border border-edge/70 bg-bg/50 px-2 py-1.5">
                <dt className="text-[10px] leading-tight text-muted">改装总价</dt>
                <dd
                  className="mt-0.5 truncate text-sm font-semibold text-accent"
                  title={build.price === null ? '待补充' : `${build.price.toLocaleString('en-US')} 哈夫币`}
                >
                  {build.price === null ? '待补充' : formatPriceWan(build.price)}
                </dd>
              </div>
              <div className="rounded border border-edge/70 bg-bg/50 px-2 py-1.5">
                <dt className="text-[10px] leading-tight text-muted">适用场景</dt>
                <dd className="mt-0.5 truncate text-sm font-semibold text-accent">{scenario}</dd>
              </div>
              <div className="rounded border border-edge/70 bg-bg/50 px-2 py-1.5">
                <dt className="text-[10px] leading-tight text-muted">录入日期</dt>
                <dd className="mt-0.5 truncate text-sm font-semibold text-accent">
                  {build.createdAt ? formatDate(build.createdAt) : '—'}
                </dd>
              </div>
            </dl>

            {build.tags.length > 0 && (
              <ul className="mt-3 flex flex-wrap gap-1.5">
                {build.tags.map((tag) => (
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
        </div>
      </header>

      <BuildCodeDetailActions code={build.code} shareUrl={shareUrl} />

      {build.note && (
        <section className="tac-panel tac-panel-plain rounded-lg p-4 sm:p-5" aria-labelledby="build-note-title">
          <h2
            id="build-note-title"
            className="flex items-center gap-2 text-[13px] font-semibold tracking-wide text-accent"
          >
            <span className="h-3.5 w-[3px] rounded-sm bg-accent" aria-hidden="true" />
            手感备注
          </h2>
          <p className="mt-2 text-[13px] leading-relaxed text-muted">{build.note}</p>
        </section>
      )}

      {related.length > 0 && (
        <section className="tac-panel tac-panel-plain rounded-lg p-4 sm:p-5">
          <SectionTitle
            as="h2"
            title="同枪其他方案"
            count={related.length}
            extra={
              <Link href="/builds" className="transition-colors hover:text-accent">
                全部改枪码 →
              </Link>
            }
          />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {related.map((item) => (
              <Link
                key={item.id}
                href={`/builds/${encodeURIComponent(item.id)}`}
                className="group flex min-w-0 items-center gap-2.5 rounded border border-edge bg-bg/40 px-2.5 py-2 transition-colors hover:border-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent/60"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm transition-colors group-hover:text-accent">
                    {item.title}
                  </span>
                  <span className="num mt-0.5 block truncate text-[11px] text-muted">
                    {item.price === null ? '价格待补充' : formatPriceWan(item.price)} ·{' '}
                    {buildScenarioLabel(item.scenario)}
                  </span>
                </span>
                <span aria-hidden="true" className="shrink-0 text-muted transition-colors group-hover:text-accent">
                  →
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* 使用说明与免责：与列表页口径一致，避免详情页单独分享时缺少上下文 */}
      <section className="tac-panel tac-panel-plain rounded-lg p-4 text-[12px] leading-relaxed text-muted sm:p-5">
        <p className="flex items-start gap-2">
          <IconWrench className="mt-0.5 h-4 w-4 shrink-0 text-accent/70" aria-hidden="true" />
          <span>
            复制改枪码后进入游戏「改装台 → 方案」粘贴即可载入整套配件；价格随赛季行情浮动，
            面板数值以游戏内实测为准。
          </span>
        </p>
        <p className="mt-2 border-l-2 border-edge pl-3 text-muted/70">
          改枪码为非官方玩家分享，版本更新后可能失效；本站不提供交易与代练服务，码的版权归原作者所有。
          发现失效或想补充方案，可回到
          <Link href="/builds" className="mx-1 text-accent/80 underline-offset-4 hover:text-accent hover:underline">
            改枪码列表
          </Link>
          录入。
        </p>
      </section>
    </article>
  );
}
