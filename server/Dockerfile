# SohBat server image: API + web panel in one compact container.
FROM node:24-bookworm-slim AS build
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY apps/web/package.json apps/web/package-lock.json apps/web/
RUN cd apps/web && npm ci
COPY apps/web apps/web
RUN cd apps/web && npm run build
COPY apps/api/package.json apps/api/package-lock.json apps/api/
RUN cd apps/api && npm ci
COPY apps/api apps/api
RUN cd apps/api && npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 \
    DATABASE_PATH=/data/sohbat.sqlite LOG_FILE=/logs/sohbat-api.log \
    WEB_DIST_PATH=/app/web-dist
WORKDIR /app
COPY --from=build /src/apps/api/dist ./dist
COPY --from=build /src/apps/api/node_modules ./node_modules
COPY --from=build /src/apps/api/package.json ./package.json
COPY --from=build /src/apps/web/dist ./web-dist
RUN mkdir -p /data /logs && chown -R node:node /data /logs /app
USER node
EXPOSE 8787
HEALTHCHECK --interval=15s --timeout=5s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]
