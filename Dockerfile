FROM node:22-slim AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY shared/package.json shared/tsconfig.json ./shared/
COPY server/package.json server/tsconfig.json ./server/
COPY client/package.json client/tsconfig.json ./client/

RUN npm install

COPY shared ./shared
COPY server ./server
COPY client ./client
COPY data ./data

RUN npm run build

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8787

COPY package.json ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/shared/dist ./shared/dist
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/client/dist ./client/dist
COPY --from=builder /app/client/public/cards ./client/public/cards
COPY --from=builder /app/data ./data

EXPOSE 8787
CMD ["node", "server/dist/index.js"]
