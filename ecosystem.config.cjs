/**
 * PM2 生产环境进程配置 — 三角洲军械库
 * 说明：package.json 为 "type": "module"，PM2 配置文件必须用 .cjs 后缀（CommonJS）。
 * 启动：pm2 start ecosystem.config.cjs && pm2 save
 * 环境变量：BUILDS_WRITE_TOKEN 不写入仓库，启动前 export 注入（pm2 save 会随进程环境持久化）。
 * @author gouxinjie
 * @created 2026-12-02
 */
module.exports = {
  apps: [
    {
      /** 进程名，后续 pm2 reload/delete 均以此为准 */
      name: 'delta-arsenal',
      /** 代码目录（部署位置） */
      cwd: '/var/www/delta',
      /** 直接调用 next 的可执行入口，避免依赖 shell 里的 pnpm 解析 */
      script: 'node_modules/next/dist/bin/next',
      /** next start：/builds 为 ISR，必须跑 Node 服务，不能纯静态托管 */
      args: 'start',
      instances: 1,
      exec_mode: 'fork',
      /** 内存超限自动重启，防止构建期数据缓存导致的缓慢泄漏 */
      max_memory_restart: '512M',
      env: {
        NODE_ENV: 'production',
        /** 站点端口，Nginx 反代到 127.0.0.1:3800 */
        PORT: '3800',
        /**
         * 改枪码写入口令：仅在启动环境显式注入时才写入进程环境。
         * 不要用 `|| ''` 兜底——空字符串会遮蔽服务器上 .env.production 的值，
         * 导致 Next 读到的永远是空口令、/api/builds 静默只读。
         */
        ...(process.env.BUILDS_WRITE_TOKEN
          ? { BUILDS_WRITE_TOKEN: process.env.BUILDS_WRITE_TOKEN }
          : {}),
      },
      /** 日志带时间戳，便于排查 */
      time: true,
    },
  ],
};
