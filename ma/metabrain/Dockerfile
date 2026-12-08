# Michael and Associates fork: MetaBrain's container. Railway builds it from ma-main (root ma/metabrain).
# Node 22.18 or later runs the TypeScript sources as they are, so nothing else is installed.
FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

COPY src ./src

# Conversations (what each one said, ran and got back) live on the service's volume.
ENV METABRAIN_DATA_DIR=/data
EXPOSE 8080

CMD ["node", "src/server.ts"]
