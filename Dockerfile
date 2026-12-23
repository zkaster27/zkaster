FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY index.html landing.html tsconfig.json vite.config.ts ./
COPY src/ ./src/
COPY public/ ./public/
RUN npm run build

FROM caddy:2-alpine AS web
FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=web /usr/bin/caddy /usr/local/bin/caddy
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY server/ ./server/
COPY src/bsc.ts src/wallet-message.ts ./src/
COPY src/markets/market.ts ./src/markets/
COPY src/privacy/rpc.ts src/privacy/config.json src/privacy/manifest.ts src/privacy/attestation.ts src/privacy/listing.ts src/privacy/abi.ts ./src/privacy/
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist/ /srv/
EXPOSE 8080
CMD ["node","server/bootstrap.mjs"]
