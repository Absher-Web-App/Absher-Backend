# Multi-stage Node 24 LTS image for Absher NestJS monorepo (core, payments, notifications)
FROM node:24-alpine AS build
WORKDIR /app

# 1. Install dependencies first so Docker caches this layer until lockfile changes
COPY package*.json ./
RUN npm ci

# 2. Copy source, build all 3 NestJS apps + TypeORM CLI dist-cli, then prune devDependencies
COPY . .
RUN npm run build:all \
  && npx tsc -p apps/core/tsconfig.cli.json \
  && npx tsc -p apps/payments/tsconfig.cli.json \
  && npx tsc -p apps/notifications/tsconfig.cli.json \
  && npm prune --omit=dev

# 3. Slim non-root runtime image (Native ESM requires package.json in runtime stage)
FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production

COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-cli ./dist-cli

# Pre-create private upload directory owned by node so mounted volume is writable by USER node
RUN mkdir -p /app/uploads/verifications \
  && chown -R node:node /app/uploads

USER node
EXPOSE 3001
CMD ["node", "dist/apps/core/main.js"]
