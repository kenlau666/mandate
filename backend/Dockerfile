# The Bot Brawl backend, for Cloud Run (or any container host). Built from a
# staging folder that `just -f backend/Justfile deploy` assembles: this
# Dockerfile, backend/ and the prebuilt off-chain library (off-chain/dist).
FROM node:22-slim AS build
WORKDIR /app
COPY off-chain/package.json off-chain/
COPY off-chain/dist off-chain/dist
COPY backend/package.json backend/package-lock.json backend/.npmrc backend/tsconfig.json backend/
WORKDIR /app/backend
RUN npm ci --no-fund --no-audit --loglevel=error
COPY backend/src src
RUN npx tsc -p tsconfig.json && npm prune --omit=dev --no-fund --no-audit --loglevel=error

FROM node:22-slim
ENV NODE_ENV=production HOST=0.0.0.0 BRAWL_DATA_DIR=/data
WORKDIR /app/backend
COPY --from=build /app/backend/node_modules node_modules
COPY --from=build /app/backend/dist dist
COPY backend/package.json .
CMD ["node", "dist/main.js"]
