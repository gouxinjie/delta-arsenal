# 三角洲军械库（Delta Arsenal）

《三角洲行动》非官方玩家工具站：弹药数据库 + 武器图鉴 + 穿甲对照矩阵 + 改枪码。

> 本站为非官方粉丝站，与《三角洲行动》官方无关。所有数据仅供玩家参考，请以游戏内实测为准。

## 功能

- **穿甲对照矩阵**：弹种 × 护甲等级速查，三色判定，出装前快速确认带几级弹。
- **弹药库**：全口径弹药数据，含穿透等级、伤害倍率、适用枪械。
- **武器图鉴**：收录枪械面板、口径、可改装槽位与官方图。
- **改枪码**：玩家整理的开火方案（烽火地带 / 全面战场），按改装总价排序，一键复制改枪码；数据存在运行时库 `data/builds.db`，站内录入器填好口令点「直接入库」即刻生效（`constants/build-codes.json` 仅作首次播种的种子与备份）。
- **搜索索引**：前端全文搜索（`public/search-index.json`）。

## 技术栈

- Next.js 15（App Router）+ TypeScript + Tailwind CSS
- SQLite（better-sqlite3）：`data/delta.db` 为构建期只读快照，`data/builds.db` 为改枪码运行时库
- 部署：阿里云 ECS（Nginx 反代 :3000 + PM2），页面以 SSG 为主，`/builds` 与 `/builds/[id]` 走 ISR，必须 `next start`

## 快速开始

```bash
# 1. 安装依赖（使用 pnpm）
pnpm install

# 2. 拉取三源数据 → 重建 data/delta.db（有阈值校验，低于阈值不写入）
pnpm run sync

# 3. 本地开发（端口 3800）
pnpm run dev

# 4. 构建 SSG
pnpm run build

# 5. 类型检查（CI 建议串联）
pnpm run typecheck
```

> 环境要求：**Node ≥ 22**（仓库根目录 `.node-version` 已声明精确版本，`fnm use` / `asdf` 会自动切换；nvm 用户请手动 `nvm use 22`）。
> `scripts/sync.mjs` 无框架依赖，可直接运行；better-sqlite3 通过 N-API 预编译产物运行，无需本地编译。

## 环境变量

| 变量 | 必填 | 说明 |
|------|------|------|
| `NEXT_PUBLIC_SITE_URL` | 生产必填 | 站点根地址（如 `https://example.com`），用于 canonical / OpenGraph / `sitemap.xml` / `robots.txt` 的绝对 URL；缺省回退 `http://localhost:3000` |
| `BUILDS_WRITE_TOKEN` | 用到录入器时必填 | 改枪码写入口令（建议 32 位以上随机串）。未配置时 `POST /api/builds` 一律返回 503，录入器只能存本地草稿 |

> 部署要点：`data/` 目录必须对 PM2 进程**可写**（首次启动会自动创建 `data/builds.db` 并从 `constants/build-codes.json` 播种），且该文件不随代码发布覆盖，需要纳入定期备份。

## 数据链路

三源互为冗余，全部在**构建期**消费：

| 数据 | 主源 | 说明 |
|------|------|------|
| 弹药全字段 | `AVA-2568/delta-gun-tierlist@main`（jsDelivr） | 含 `penetration_matrix`，矩阵页数据现成 |
| 枪械面板 + 官方图 | `jiansenc/DeltaForceData@main`（jsDelivr） | `ammo[].objectID` 建立弹药 ↔ 武器关联 |
| 武器补充 | npm 包 `delta-force-core`（本地，68 把） | 按名称归一 + 官方 `weapon_id` 去重，补 DFD 缺失枪械（补入 21 把） |
| 图片 | `playerhub.df.qq.com`（腾讯 CDN） | 构建期下载至 `public/img/weapons`（武器图）与 `public/img/ammo`（口径贴图），禁止热链 |

- 武器合并去重后入库 69 把（DFD 47 + `delta-force-core` 补 21 + tierlist 补 1），补充源与主源同名武器按官方 `weapon_id` 去重，不算缺失。
- `data/delta.db` 为入库真源，**不要手改**，重建走 `pnpm run sync`。
- `tmp/*_cache.json` 为拉取失败时的本地回退缓存，sync 失败优先检查缓存新鲜度。

## 目录结构

```
app/                  Next.js 路由
components/commons/   公共组件（每组件独立文件夹 + index.tsx）
hooks/                通用前端行为 Hook（useOverlay：滚动锁定 / Esc / 焦点陷阱）
constants/            游戏常量与站点常量（含口径图标真源 caliber-icons.json、改枪码种子 build-codes.json）
lib/                  数据库读取层（db.ts）
scripts/              sync.mjs 等脚本
data/                 delta.db（构建期生成物）+ builds.db（改枪码运行时库，不随发布覆盖，需备份）
public/img/weapons/   构建期下载的武器图
public/img/ammo/      构建期下载的口径贴图
public/search-index.json  前端搜索索引（sync 生成）
tmp/                  抓取缓存（gitignore）
```

## 约定

- 主题色 token 以 `app/globals.css` 为唯一事实源（暗色主题：底 `#0a0f15` / 面板 `#101922` / 强调青绿 `#2fe3a4`；浅色主题见同文件 `[data-theme="light"]`），组件统一走 CSS 变量，不散落硬编码。
- 数字、口径一律等宽字体。
- 页面必须带数据版本标注与「非官方」声明。
- 穿甲矩阵三色判定以 `lib/penetration.ts` 的 `judge()` 与矩阵页图例（`PEN_RULES`）为准，两处阈值需同步；页面标注「仅供参考，以游戏内实测为准」。

## 免责声明

本项目仅用于学习与玩家交流，所有游戏数据、图片版权归原版权方所有。若有不妥，请联系处理。
