FROM node:22-alpine
RUN apk add --no-cache tzdata docker-cli docker-cli-compose \
  && docker --version \
  && docker compose version \
  && mkdir -p /data \
  && chown node:node /data
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8091 TZ=Europe/Nicosia
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
USER node
EXPOSE 8091
CMD ["npm", "start"]
