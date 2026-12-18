# ==============================================================================
# Smart LMS — Multi-Stage NestJS 10 Dockerfile (Targets: `api` and `worker`)
# ==============================================================================

FROM node:22-alpine AS deps
RUN apk add --no-cache libc6-compat openssl
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN npm ci

FROM node:22-alpine AS builder
RUN apk add --no-cache libc6-compat openssl
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api

RUN rm -rf node_modules/@smart-lms/shared && mkdir -p node_modules/@smart-lms && ln -s ../../packages/shared node_modules/@smart-lms/shared
RUN npx prisma generate --schema=apps/api/prisma/schema.prisma
RUN npm run build --workspace=@smart-lms/shared
RUN npm run build --workspace=@smart-lms/api

# ------------------------------------------------------------------------------
# Target 1: HTTP REST + OpenAPI Server (`api` on :4000)
# ------------------------------------------------------------------------------
FROM node:22-alpine AS api
RUN apk add --no-cache openssl wget curl
ARG GIT_COMMIT_SHA=unknown
LABEL org.opencontainers.image.revision="${GIT_COMMIT_SHA}"
ENV NODE_ENV=production
WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
RUN rm -rf node_modules/@smart-lms/shared && mkdir -p node_modules/@smart-lms && ln -s ../../packages/shared node_modules/@smart-lms/shared
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder /app/apps/api/prisma ./apps/api/prisma
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY docker/api-entrypoint.sh /usr/local/bin/api-entrypoint.sh
RUN tr -d '\r' < /usr/local/bin/api-entrypoint.sh > /usr/local/bin/entrypoint && chmod +x /usr/local/bin/entrypoint && rm /usr/local/bin/api-entrypoint.sh

WORKDIR /app/apps/api
EXPOSE 4000
ENTRYPOINT ["/usr/local/bin/entrypoint"]
CMD ["node", "dist/main.js"]

# ------------------------------------------------------------------------------
# Target 2: Isolated BullMQ Async Worker (`worker` with internal probe :4001)
# ------------------------------------------------------------------------------
FROM node:22-alpine AS worker
RUN apk add --no-cache openssl git wget curl bash
ARG GIT_COMMIT_SHA=unknown
LABEL org.opencontainers.image.revision="${GIT_COMMIT_SHA}"
ENV NODE_ENV=production
WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
RUN rm -rf node_modules/@smart-lms/shared && mkdir -p node_modules/@smart-lms && ln -s ../../packages/shared node_modules/@smart-lms/shared
COPY --from=builder /app/apps/api/package.json ./apps/api/package.json
COPY --from=builder /app/apps/api/prisma ./apps/api/prisma
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY docker/api-entrypoint.sh /usr/local/bin/api-entrypoint.sh
RUN tr -d '\r' < /usr/local/bin/api-entrypoint.sh > /usr/local/bin/entrypoint && chmod +x /usr/local/bin/entrypoint && rm /usr/local/bin/api-entrypoint.sh \
    && mkdir -p /tmp/autograde-work

WORKDIR /app/apps/api
EXPOSE 4001
ENTRYPOINT ["/usr/local/bin/entrypoint"]
CMD ["node", "dist/main.worker.js"]
