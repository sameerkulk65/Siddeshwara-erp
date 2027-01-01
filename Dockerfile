# One image: the API, which also serves the built web app.
# Debian trixie ships PostgreSQL 17 client tools, matching the database in docker-compose.yaml.
FROM node:24-trixie-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS build
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --include=dev
COPY server server
COPY web web
RUN npm run build && npm prune --omit=dev

FROM base
# pg_dump, used by the backup feature.
RUN apt-get update && apt-get install -y --no-install-recommends postgresql-client && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production PORT=4000 WEB_DIR=/app/web/dist UPLOAD_DIR=/data/uploads BACKUP_DIR=/data/backups
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/server/package.json server/
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/server/prisma server/prisma
COPY --from=build /app/web/dist web/dist
RUN mkdir -p /data/uploads /data/backups && chown -R node:node /data
USER node
WORKDIR /app/server
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s CMD node -e "fetch('http://127.0.0.1:4000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Bring the database up to date, create the first admin if there is none, then serve.
CMD ["sh", "-c", "/app/node_modules/.bin/prisma migrate deploy && node dist/seed.js && exec node dist/index.js"]
