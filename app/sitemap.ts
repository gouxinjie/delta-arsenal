/**
 * 站点地图（构建期生成 sitemap.xml）
 * @description 收录静态路由与改枪码详情页；武器详情由 /weapons 页抽屉承载，不再单列 URL；
 *              数据源缺失时降级为静态路由，不阻塞构建
 * @author gouxinjie
 * @created 2026-11-26
 * @updated 2026-12-03（移除武器详情页，收录改枪码详情页）
 */

import type { MetadataRoute } from 'next';
import { getBuildCodeRecords } from '@/lib/build-codes';
import { SITE_URL } from '@/constants/site';

/** 静态页面路径与优先级（首页与核心矩阵最高） */
const STATIC_ROUTES: { path: string; priority: number }[] = [
  { path: '', priority: 1 },
  { path: '/ammo/matrix', priority: 0.9 },
  { path: '/ammo', priority: 0.8 },
  { path: '/weapons', priority: 0.8 },
  { path: '/builds', priority: 0.8 },
  { path: '/about', priority: 0.3 },
];

export default function sitemap(): MetadataRoute.Sitemap {
  const base = SITE_URL.replace(/\/$/, '');

  const staticEntries: MetadataRoute.Sitemap = STATIC_ROUTES.map((route) => ({
    url: `${base}${route.path}`,
    changeFrequency: 'weekly',
    priority: route.priority,
  }));

  let buildEntries: MetadataRoute.Sitemap = [];
  try {
    // 只需要 id，取原始记录即可：getBuildCodes 会额外解析整张武器表，纯属浪费
    buildEntries = getBuildCodeRecords().map((build) => ({
      // 方案 id 由人工录入生成，可能含中文 / 空格，必须编码后再拼进 URL
      url: `${base}/builds/${encodeURIComponent(build.id)}`,
      changeFrequency: 'weekly',
      priority: 0.5,
    }));
  } catch (err) {
    console.error('[sitemap] 改枪码列表读取失败，跳过方案详情页', err);
  }

  return [...staticEntries, ...buildEntries];
}
