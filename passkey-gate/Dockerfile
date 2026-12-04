FROM node:22-alpine

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY server.mjs ./

RUN mkdir -p /data && chown -R node:node /app /data
USER node

EXPOSE 8081
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8081/api/ping/ >/dev/null || exit 1

CMD ["node", "server.mjs"]
