# Step 3.4 — Multi-stage non-root production Dockerfile for @collab/web
# Stage 1 (builder): installs monorepo workspace deps and builds @collab/shared + @collab/web.
FROM node:26.15.0-alpine AS builder
WORKDIR /app

# Enable pnpm@9 matching the root packageManager pin.
RUN npm install -g pnpm@9.15.9

# Copy workspace manifests first to maximize Docker layer caching for dependencies.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json turbo.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/

RUN pnpm install --frozen-lockfile --filter @collab/web...

# Copy source trees and compile shared types + Vite production bundle.
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter @collab/shared build && pnpm --filter @collab/web build

# Stage 2 (runtime): minimal Alpine image serving static assets as non-root `node`.
FROM node:26.15.0-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080

# Copy only built assets and the zero-dep static SPA server owned by non-root user `node`.
COPY --from=builder --chown=node:node /app/apps/web/dist ./dist
COPY --from=builder --chown=node:node /app/apps/web/serve.mjs ./serve.mjs

USER node
EXPOSE 8080

CMD ["node", "serve.mjs"]
