# One image = API + worker + built frontend, served from one URL.
# Redis, MySQL and Elasticsearch are external (docker-compose locally, managed services in the cloud).

FROM node:20-alpine AS web
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci --ignore-scripts
COPY frontend/ ./
RUN npm run build

FROM node:20-alpine
# redis is only started when EMBEDDED_REDIS=true (see docker-entrypoint.sh)
RUN apk add --no-cache redis
WORKDIR /app/backend
COPY backend/package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY backend/src ./src
COPY backend/tsconfig.json ./
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
COPY --from=web /app/frontend/dist /app/frontend/dist
ENV NODE_ENV=production PORT=4000 STATIC_DIR=../frontend/dist
EXPOSE 4000
# Do not run as root inside the container.
USER node
CMD ["/bin/sh", "/app/docker-entrypoint.sh"]
