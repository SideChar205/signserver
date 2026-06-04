# ── Stage 1: build ──────────────────────────────────────────────────────────
FROM node:20-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY server.ts ./
COPY lib/ ./lib/
COPY routes/ ./routes/

RUN npm run build

# ── Stage 2: runtime ────────────────────────────────────────────────────────
FROM node:20-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production

COPY package*.json ./
RUN npm ci --omit=dev

COPY --from=builder /app/dist ./dist

# Persistent volumes: certs and pdfs are mounted at runtime
VOLUME ["/app/certs", "/app/pdfs"]

EXPOSE 4000

CMD ["node", "dist/server.js"]
