FROM node:22-alpine AS web-builder
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM node:22-alpine
RUN apk add --no-cache tzdata docker-cli docker-cli-compose \
  && docker --version \
  && docker compose version \
  && mkdir -p /data \
  && chown node:node /data
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8091 TZ=UTC
WORKDIR /app
COPY package.json package-lock.json LICENSE ./
COPY src ./src
COPY data ./data
COPY public ./public
COPY --from=web-builder /web/dist ./web/dist
USER node
EXPOSE 8091
CMD ["node", "src/server.js"]
