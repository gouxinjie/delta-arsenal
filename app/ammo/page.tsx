import { Suspense } from 'react';
import { getAmmoWeaponMap, getAmmoWithWeapons } from '@/lib/db';
import { toAmmoView } from '@/lib/view';
import AmmoBrowser from '@/components/commons/AmmoBrowser';
import AmmoDeepLink from '@/components/commons/AmmoDeepLink';
import PageHero from '@/components/commons/PageHero';
import { IconAmmo } from '@/components/commons/icons';

export const metadata = { title: '弹药库' };

export default function AmmoPage() {
  // 弹药 -> 适用武器（含图片）映射，一次性查完避免逐条查询
  const weaponMap = getAmmoWeaponMap();
  // effects / matrix 均为 JSON 字符串：统一由 toAmmoView 解析并裁剪，
  // 矩阵仅供矩阵页使用，不下发到客户端
  const ammo = getAmmoWithWeapons().map((a) => toAmmoView(a, weaponMap[a.id] ?? []));

  return (
    <div>
      <PageHero
        title="弹药库"
        icon={<IconAmmo className="w-6 h-6" />}
        subtitle="按口径分组浏览，点击条目查看详情。穿透等级越高，对高等级护甲的压制越强。"
      />
      {/* 列表本体不依赖 query 参数，保持完整静态输出（118 条弹药都在首屏 HTML 里） */}
      <AmmoBrowser ammo={ammo} />
      {/* 深链定位独立成渲染 null 的极小组件：useSearchParams 只在这个 Suspense 边界内使用，
          静态预渲染时降级的只有它自己，不会再把整个弹药列表从首屏 HTML 里拿掉 */}
      <Suspense fallback={null}>
        <AmmoDeepLink ammo={ammo} />
      </Suspense>
    </div>
  );
}
