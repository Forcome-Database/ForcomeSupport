# 后端镜像（ADR 0005、0006）：一个镜像，api、worker、migrate 三个入口，用 command 选择：
#   docker run <image>                          → api（默认）
#   docker run <image> node dist/worker.mjs     → worker
#   docker run <image> node dist/migrate.mjs    → migrate（一次性，先于 api 与 worker）
#   docker run <image> node dist/seed.mjs       → 灌示例数据（只用于非生产环境，先跑 migrate）
#   docker run <image> node dist/reset-inbound.mjs → 重放来信：清空收信与工单（只用于非生产环境，先停 worker）
#   docker run <image> node dist/import-aftersales.mjs <登记表> [--mapping <映射表>] [--dry-run]
#                                               → 售后登记表导入（一次性，各环境都用；表格挂进容器，docs/部署说明.md）
#   docker run <image> node dist/import-knowledge.mjs <知识表> [--dry-run]
#                                               → 知识条目批量导入（一次性，上线前；表格挂进容器，docs/部署说明.md）
# 构建上下文是仓库根目录：docker build -f apps/server/Dockerfile -t forcome-server .
FROM node:24-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json apps/server/
COPY packages/calendar/package.json packages/calendar/
COPY packages/config/package.json packages/config/
COPY packages/contracts/package.json packages/contracts/
COPY packages/fixtures/package.json packages/fixtures/
RUN pnpm install --frozen-lockfile --filter "@forcome/server..."
COPY packages packages
COPY apps/server apps/server
RUN pnpm --filter @forcome/server build \
 && pnpm --filter @forcome/server deploy --prod --legacy /out

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /out/package.json ./package.json
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /repo/apps/server/dist ./dist
COPY --from=build /repo/apps/server/drizzle ./drizzle
# 来信附件目录（ATTACHMENT_DIR，deploy/compose.yml 把附件卷挂在这里，合并期待办 09）：先建好交给 node，命名卷第一次挂上时沿用这个属主
RUN mkdir -p /var/lib/forcome/attachments && chown -R node:node /var/lib/forcome
USER node
CMD ["node", "dist/api.mjs"]
