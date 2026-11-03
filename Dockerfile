# Imagen para publicar la tienda (Railway, Render, un VPS con Docker, etc.)
FROM node:22-bookworm-slim AS deps
WORKDIR /app
# herramientas para compilar better-sqlite3 si no hay binario listo para esta plataforma
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=3000
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# la base de datos, las fotos subidas, comprobantes y facturas van en /data (montar ahí un disco persistente)
RUN mkdir -p /data
EXPOSE 3000
CMD ["node", "src/server.js"]
