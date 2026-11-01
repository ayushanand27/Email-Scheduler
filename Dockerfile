# One image = API + worker + built frontend, served from one URL.
# Redis and search can run inside (EMBEDDED_REDIS / EMBEDDED_ZINC); MySQL is external (docker-compose locally, Azure in the cloud).

FROM node:22-alpine AS web
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci --ignore-scripts
COPY frontend/ ./
RUN npm run build

# ZincSearch: one static binary, copied in so the app can run its own Elasticsearch-compatible search.
FROM public.ecr.aws/zinclabs/zincsearch:latest AS zinc

FROM node:22-alpine
# redis is only started when EMBEDDED_REDIS=true (see docker-entrypoint.sh)
# upgrade OS packages to their patched versions, then add redis
RUN apk upgrade --no-cache && apk add --no-cache redis
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci --omit=dev --ignore-scripts \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /opt/yarn* /usr/local/bin/yarn* /root/.npm
# npm is removed above: the app is started with tsx directly, and a package manager has no job in a running container.
COPY backend/src ./src
COPY backend/tsconfig.json ./
COPY --from=zinc /go/bin/zincsearch /usr/local/bin/zincsearch
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
COPY --from=web /app/frontend/dist /app/frontend/dist
ENV NODE_ENV=production PORT=4000 STATIC_DIR=../frontend/dist
EXPOSE 4000
# Do not run as root inside the container.
USER node
CMD ["/bin/sh", "/app/docker-entrypoint.sh"]
