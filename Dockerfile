FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=8080 \
    PROVIDER=duckduckgo

WORKDIR /app
COPY package.json server.js ./
COPY public ./public

USER node
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/healthz || exit 1

CMD ["node", "server.js"]
