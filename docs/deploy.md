# 部署手册 — 阿里云 ECS（Nginx 反代 3800 + PM2）

> 本文记录三角洲军械库从零到上线的完整部署流程，以及实际踩过的坑。
> 最后更新：2026-12-02 / 编写：gouxinjie

## 一、部署架构

```
用户浏览器
   │  http://delta.gouxinjie.com （80，不启用 HTTPS）
   ▼
Nginx（ECS 本机）
   │  /etc/nginx/conf.d/server_delta-arsenal.conf
   │  proxy_pass http://127.0.0.1:3800
   ▼
PM2 → next start（Node 22.23.2，进程名 delta-arsenal）
   │  代码目录 /var/www/delta
   ▼
SQLite：data/delta.db（构建期快照）+ data/builds.db（运行时改枪码库）
```

关键约束：`/builds` 是 ISR 页面，必须在 Node 服务里跑（`next start`），不能用纯静态托管；3800 端口只在回环地址监听，公网只开放 80。

| 项目 | 取值 |
|---|---|
| 域名 | `delta.gouxinjie.com`（HTTP，无证书） |
| ECS 公网 IP | `47.101.33.206` |
| 部署目录 | `/var/www/delta` |
| 应用端口 | `3800` |
| PM2 进程名 | `delta-arsenal` |
| Node 版本 | `22.23.2`（nvm 安装，与系统自带 Node 20 共存） |
| pnpm 版本 | `10.24.0` |
| 服务器系统 | Aliyun Linux 3（glibc 2.32） |
| Nginx 站点配置 | `/etc/nginx/conf.d/server_delta-arsenal.conf` |

## 二、服务器初始化（一次性）

### 2.1 安装 Node 22（国内网络）

GitHub 直连不通，nvm 以及 Node 二进制都走国内镜像：

```bash
# nvm 从 Gitee 镜像安装
git clone https://gitee.com/mirrors/nvm.git ~/.nvm
echo 'export NVM_DIR="$HOME/.nvm"' >> ~/.bashrc
echo '[ -s "$NVM_DIR/nvm.sh" ] && . "$NVM_DIR/nvm.sh"' >> ~/.bashrc
source ~/.bashrc

# Node 二进制走 npmmirror
export NVM_NODEJS_ORG_MIRROR=https://npmmirror.com/mirrors/node/
nvm install 22.23.2
nvm alias default 22.23.2
node -v          # v22.23.2
which node       # /root/.nvm/versions/node/v22.23.2/bin/node
```

系统自带的 Node 20 保留不动，nvm 只是把默认 shell 切到 22，不影响其他项目。

### 2.2 pnpm、pm2 与编译工具链

```bash
npm config set registry https://registry.npmmirror.com
export COREPACK_NPM_REGISTRY=https://registry.npmmirror.com
corepack enable && corepack prepare pnpm@10.24.0 --activate
pnpm config set registry https://registry.npmmirror.com --global
npm i -g pm2

# better-sqlite3 需要源码编译：gcc ≥ 10（-std=c++20）、make、python3；rsync 供 Actions 推代码
yum install -y gcc-c++ make python3 rsync
```

> 必须确认 `pnpm` / `pm2` 安装在 Node 22 的全局目录里。如果早先在 Node 20 下装过，`nvm use 22` 之后会 `command not found`。部署工作流已内置幂等兜底：找不到就装到当前 Node 版本下。

## 三、目录与运行环境变量

```bash
mkdir -p /var/www/delta

# 改枪码写入口令：只在服务器保存，不进 git、不进 GitHub Secrets
echo "BUILDS_WRITE_TOKEN=$(openssl rand -hex 24)" > /var/www/delta/.env.production
chmod 600 /var/www/delta/.env.production
```

- `next start` 启动时自动加载 `.env.production`，`/api/builds` 据此鉴权；未配置时一律拒绝写入（fail closed）
- 修改该文件后需 `pm2 restart delta-arsenal --update-env` 才生效
- `rsync --delete` 已排除该文件，不会被部署覆盖或删除
- `data/builds.db` 首次启动自动创建，并从 `constants/build-codes.json` 播种

## 四、域名与安全组

1. 阿里云 DNS 添加 A 记录：`delta.gouxinjie.com → 47.101.33.206`
2. 安全组入方向放行 **TCP 80** 与 **TCP 22**（22 供 GitHub Actions 登录）；**不要**放行 3800

## 五、Nginx 配置

写入 `/etc/nginx/conf.d/server_delta-arsenal.conf`：

```nginx
# 三角洲军械库 — 生产站点反向代理（http://delta.gouxinjie.com）
server {
    listen 80;
    server_name delta.gouxinjie.com;

    server_tokens off;
    charset utf-8;

    access_log /var/log/nginx/delta-arsenal.access.log;
    error_log  /var/log/nginx/delta-arsenal.error.log warn;

    client_max_body_size 2m;

    gzip on;
    gzip_comp_level 5;
    gzip_min_length 1k;
    gzip_vary on;
    gzip_types text/css text/plain text/javascript application/javascript
               application/json application/xml image/svg+xml;

    # Next 构建产物：文件名带 hash，永久缓存，直接读磁盘
    location /_next/static/ {
        alias /var/www/delta/.next/static/;
        add_header Cache-Control "public, max-age=31536000, immutable";
        access_log off;
    }

    # 构建期下载到 public/img 的图片
    location /img/ {
        alias /var/www/delta/public/img/;
        add_header Cache-Control "public, max-age=604800";
        access_log off;
    }

    # 其余请求交给 Next（SSG 页面 + ISR + /api/builds）
    location / {
        proxy_pass http://127.0.0.1:3800;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
        proxy_read_timeout 60s;
    }
}
```

```bash
nginx -t && systemctl enable nginx --now && systemctl reload nginx
```

要点：

- `location /` 不设缓存，保证 `/builds` 写入后 `revalidatePath` 失效能立刻看到新数据
- `/_next/static/` 与 `/img/` 直接读磁盘，不经过 Node
- 若访问返回 **502**：先确认 PM2 进程在线；再排查 SELinux 拦截

```bash
getenforce
setsebool -P httpd_can_network_connect 1 && systemctl reload nginx
```

## 六、GitHub Actions 自动部署

### 6.1 仓库内文件

- `.github/workflows/deploy.yml`：推 `main` 触发
- `ecosystem.config.cjs`：PM2 配置（`package.json` 是 `"type": "module"`，配置文件必须 `.cjs`）

PM2 配置核心字段：

```js
module.exports = {
  apps: [{
    name: 'delta-arsenal',
    cwd: '/var/www/delta',
    script: 'node_modules/next/dist/bin/next',
    args: 'start',
    env: {
      NODE_ENV: 'production',
      PORT: '3800',
      // 仅在启动环境显式注入时才覆盖，避免空字符串遮蔽 .env.production
      ...(process.env.BUILDS_WRITE_TOKEN
        ? { BUILDS_WRITE_TOKEN: process.env.BUILDS_WRITE_TOKEN }
        : {}),
    },
  }],
};
```

### 6.2 仓库 Secrets

| Secret | 说明 |
|---|---|
| `ECS_HOST` | `47.101.33.206` |
| `ECS_USER` | `root`（建议后续换专用部署用户） |
| `ECS_SSH_KEY` | 部署私钥全文；对应公钥追加到服务器 `~/.ssh/authorized_keys` |

生成与配置：

```bash
ssh-keygen -t ed25519 -C deploy -f ~/.ssh/delta_deploy
ssh-copy-id -i ~/.ssh/delta_deploy.pub root@47.101.33.206
# 私钥内容（含 BEGIN/END 两行）粘贴到 ECS_SSH_KEY
```

### 6.3 工作流做的事

```
push main
 → checkout
 → 写入 SSH 私钥（printf 保留换行）、ssh-keyscan
 → rsync 代码到 ECS（服务器无需访问 GitHub）
 → ssh 到服务器执行构建脚本（heredoc 传参）
      pnpm install → 探测 better-sqlite3 → sync → build → pm2 startOrReload
 → 健康检查 curl 127.0.0.1:3800
```

关键实现细节：

- 私钥用 `printf '%s\n' "$SSH_KEY" > file` 写入，`echo` 会丢换行导致 `error in libcrypto`
- 远程脚本用 `ssh host bash -s <<'REMOTE'` 传入，**不要**用 `ssh host '...'` 包裹：脚本内部 `require('better-sqlite3')` 的单引号会提前闭合外层引号，命令被拆碎
- rsync 排除项必须包含 `data/builds.db`、`.env.production`、`.env.local`、`node_modules`、`.next`、`tmp`、`.git`
- 构建脚本 `set -e`：任何一步失败都不会执行 `pm2 startOrReload`，线上保持旧版本
- `concurrency` 保证同一时刻只有一个部署

### 6.4 better-sqlite3 必须源码编译（本项目最大的坑）

`better-sqlite3@13.2.0` 把预编译二进制随 npm tarball 分发（`prebuilds/linux-x64.node`），该二进制要求 **glibc ≥ 2.33**，而 Aliyun Linux 3 只有 2.32，加载时报：

```
/lib64/libc.so.6: version `GLIBC_2.33' not found
```

同时它的 `binding.gyp` 有 `prebuild_exists` 判断——检测到自带 prebuild 时编译目标降级为 `type: none`，所以 **`pnpm install` 和 `pnpm rebuild` 都不会编译任何东西**。必须显式强制：

```bash
cd /var/www/delta
source ~/.nvm/nvm.sh && nvm use 22.23.2
export npm_config_disturl=https://npmmirror.com/mirrors/node   # node-gyp 头文件走国内镜像

PKG_DIR=$(node -p "require('path').dirname(require.resolve('better-sqlite3/package.json'))")
( cd "$PKG_DIR" && npx --yes node-gyp rebuild --release --force_build=1 --jobs=2 )

# 验证
node -e "new (require('better-sqlite3'))(':memory:'); console.log('sqlite ok')"
```

产物位于包内 `build/Release/better_sqlite3.node`。加载优先级是 `build/Debug → build/Release → prebuilds`，所以编出该文件后就会覆盖不兼容的预编译包。编译耗时约 3–8 分钟（SQLite 单文件 9.5MB 源码 + LTO）。

工作流已内置自动探测：加载失败则自动执行上面的 `node-gyp rebuild`，无需人工干预。

## 七、首次部署与验证

```bash
# 本地
git push origin main
```

到仓库 Actions 页观察 `Deploy to ECS`，首次约 3–10 分钟（含编译）。跑通后在服务器验证：

```bash
curl -sI http://127.0.0.1:3800/                            # 200
curl -sI -H 'Host: delta.gouxinjie.com' http://127.0.0.1/   # 200
pm2 status                                                  # delta-arsenal online
```

浏览器验收：首页数据版本标注与「非官方」声明、`/matrix` 三色判定与免责文案、`/builds` 列表与录入器。

配置开机自启（一次性）：

```bash
pm2 save
pm2 startup      # 执行它输出的那条命令
systemctl is-enabled nginx
```

## 八、日常发布与回滚

```bash
git push origin main      # 触发自动部署
```

- **失败**：Actions 停在失败步骤，不执行 `pm2 startOrReload`，线上仍是旧版本；修好后点 `Re-run all jobs`
- **回滚**：`git revert <提交>` 后推送，或直接 `Re-run` 上一个成功的运行记录

## 九、数据与备份

| 文件 | 性质 | 处理 |
|---|---|---|
| `data/delta.db` | `pnpm run sync` 生成物，入库 | 不要手改，下次 sync 会覆盖 |
| `data/builds.db` | 运行时改枪码库，**不入 git** | 定期备份，误删只会回到种子数据 |
| `constants/build-codes.json` | 种子与人工备份 | 首次启动/删库后用于重新播种 |
| `.env.production` | 写入口令 | 仅存服务器，不提交 |

```bash
# 备份改枪码库
mkdir -p ~/backup
cp /var/www/delta/data/builds.db ~/backup/builds-$(date +%F).db
```

## 十、故障排查速查

| 现象 | 原因 | 处理 |
|---|---|---|
| 502 Bad Gateway | 3800 无监听 / 应用未启动 / SELinux 拦截 | `pm2 status`；`ss -lntp \| grep 3800`；`setsebool -P httpd_can_network_connect 1` |
| `pnpm: command not found` | 非交互 shell 未加载 .bashrc，或 pnpm 装在旧 Node 版本下 | 工作流已兜底自动安装 |
| `GLIBC_2.33 not found` | 用了 better-sqlite3 预编译包 | 见 6.4，`node-gyp rebuild --force_build=1` |
| `id argument must be of type string` | ssh 远程脚本引号嵌套被拆碎 | 改用 heredoc `bash -s <<'REMOTE'` |
| `NODE_MODULE_VERSION` 不匹配 / 原生模块崩溃 | pm2 daemon 仍跑在 Node 20 下 | `ps -ef \| grep -i pm2` 确认 node 路径，必要时 `pm2 kill` 后用 Node 22 重启 |
| sync 报源站超时 | 首次部署无 `tmp/` 缓存兜底 | 重试；检查 jsDelivr 与腾讯 CDN 连通性 |
| 录入改枪码提示无权限 | `.env.production` 缺失或改动后未重载 | 补文件后 `pm2 restart delta-arsenal --update-env` |

## 十一、红线

1. `data/delta.db` 是生成物，禁止手改
2. `data/builds.db` 是线上数据唯一真源，禁止删除；`rsync` 排除项不可移除
3. `BUILDS_WRITE_TOKEN` 只存服务器 `.env.production`，不进仓库、不进 Actions Secrets
4. 服务器上 `/var/www/delta` 不要手工改代码，部署会以仓库内容为准覆盖
5. 3800 端口不对公网开放，只允许 Nginx 本机转发
6. 本站不启用 HTTPS（当前决策），如需启用需同步调整安全头与 HSTS 策略
