# ==============================================================================
# Smart LMS — Next.js 14 App Router Standalone Image (`web` on :3000)
# ==============================================================================

FROM node:20-alpine AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN npm ci

FROM node:20-alpine AS builder
RUN apk add --no-cache libc6-compat
WORKDIR /app

ARG NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL}
ENV NEXT_TELEMETRY_DISABLED=1

COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/web ./apps/web

RUN rm -rf node_modules/@smart-lms/shared && mkdir -p node_modules/@smart-lms && ln -s ../../packages/shared node_modules/@smart-lms/shared
RUN npm run build --workspace=@smart-lms/shared
RUN npm run build --workspace=@smart-lms/web
RUN mkdir -p /app/apps/web/public

FROM node:20-alpine AS runner
RUN apk add --no-cache wget curl
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

COPY --from=builder /app/apps/web/.next/standalone ./
COPY --from=builder /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
RUN if [ -d node_modules ]; then rm -rf node_modules/@smart-lms/shared && mkdir -p node_modules/@smart-lms && ln -s ../../packages/shared node_modules/@smart-lms/shared; fi
COPY --from=builder /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=builder /app/apps/web/public ./apps/web/public

EXPOSE 3000
CMD ["node", "apps/web/server.js"]
