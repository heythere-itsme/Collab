# Step 3.4 — Multi-stage non-root production Dockerfile for @collab/server
# Stage 1 (builder): installs workspace deps and compiles @collab/shared + @collab/server.
FROM node:26.15.0-alpine AS builder
WORKDIR /app

# Enable pnpm@9 matching the root packageManager pin.
RUN npm install -g pnpm@9.15.9

# Copy manifests first to preserve dependency cache across code-only edits.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json turbo.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/

RUN pnpm install --frozen-lockfile --filter @collab/server...

# Copy sources (plus shared floorplan JSON for server-side zone checks) and compile.
COPY packages/shared packages/shared
COPY apps/server apps/server
COPY apps/web/public/assets/maps/office-floorplan.json apps/web/public/assets/maps/office-floorplan.json
RUN pnpm --filter @collab/shared build && pnpm --filter @collab/server build

# Deploy a pruned production-only directory with no devDependencies.
RUN pnpm --filter @collab/server deploy --prod /out

# Stage 2 (runtime): lean Alpine image running Fastify + Socket.IO as non-root `node`.
FROM node:26.15.0-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3001

# Copy pruned server output, compiled shared package, and floorplan JSON for server-side zone checks.
COPY --from=builder --chown=node:node /out ./apps/server
COPY --from=builder --chown=node:node /app/apps/web/public/assets/maps/office-floorplan.json ./apps/web/public/assets/maps/office-floorplan.json

USER node
EXPOSE 3001

CMD ["node", "apps/server/dist/index.js"]
