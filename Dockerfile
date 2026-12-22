# Everything in one container, for free hosting. docker-compose.yml uses the separate images in apps/.
FROM node:22-slim AS api
WORKDIR /app
COPY apps/api/package.json apps/api/package-lock.json ./
RUN npm ci
COPY apps/api .
RUN npm run build && npm prune --omit=dev

FROM node:22-slim AS web
WORKDIR /app
COPY apps/web/package.json apps/web/package-lock.json ./
RUN npm ci
COPY apps/web .
ENV API_URL=http://127.0.0.1:4000 NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:22-slim
ENV NODE_ENV=production NODE_OPTIONS=--max-old-space-size=160 MALLOC_ARENA_MAX=2
WORKDIR /srv
COPY --from=api /app/node_modules api/node_modules
COPY --from=api /app/dist api/dist
COPY --from=api /app/migrations api/migrations
COPY --from=api /app/package.json api/
COPY --from=web /app/.next/standalone web
COPY --from=web /app/.next/static web/.next/static
COPY --from=web /app/public web/public
COPY start.mjs .
USER node
EXPOSE 3000
CMD ["node", "start.mjs"]
