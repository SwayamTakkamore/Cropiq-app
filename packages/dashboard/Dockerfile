FROM node:20-slim AS builder
WORKDIR /app
COPY package.json ./
RUN npm install
COPY . .
# Rewrite destinations are baked into the standalone build, so the service
# URLs must be provided at build time (defaults match docker-compose network).
ARG SATELLITE_API=http://satellite-pipeline:8000
ARG ML_API=http://ml-engine:8000
ARG ZK_API=http://zk-contracts:8000
ENV SATELLITE_API=$SATELLITE_API ML_API=$ML_API ZK_API=$ZK_API
RUN npm run build

FROM node:20-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
EXPOSE 3000
CMD ["node", "server.js"]
