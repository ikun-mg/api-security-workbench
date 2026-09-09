FROM node:24.13.0-bookworm-slim AS build
WORKDIR /workspace
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/harness/package.json apps/harness/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm install --global npm@11.19.1 --no-audit --no-fund \
    && npm ci --no-audit --no-fund
COPY apps/harness apps/harness
RUN npm run build --workspace @secure-gateway/harness

FROM node:24.13.0-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /workspace/apps/harness/dist ./dist
USER node
CMD ["node", "dist/server.js"]
