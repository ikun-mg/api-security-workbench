FROM node:24.13.0-bookworm-slim AS build
WORKDIR /workspace
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/harness/package.json apps/harness/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm install --global npm@11.19.1 --no-audit --no-fund \
    && npm ci --no-audit --no-fund
COPY apps/api apps/api
COPY scripts/experiments scripts/experiments
RUN npm run build --workspace @secure-gateway/api \
    && cp -R apps/api/dist /tmp/api-dist

FROM node:24.13.0-bookworm-slim AS production-dependencies
WORKDIR /workspace
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/harness/package.json apps/harness/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm install --global npm@11.19.1 --no-audit --no-fund \
    && npm ci --omit=dev --no-audit --no-fund

FROM node:24.13.0-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /workspace
COPY --from=production-dependencies /workspace/node_modules ./node_modules
COPY --from=build /workspace/package.json ./package.json
COPY --from=build /workspace/apps/api/package.json ./apps/api/package.json
COPY --from=build /tmp/api-dist ./apps/api/dist
COPY --from=build /workspace/scripts/experiments ./scripts/experiments
RUN mkdir -p /workspace/reports/experiments && chown -R node:node /workspace/reports
USER node
CMD ["npm", "run", "start", "--workspace", "@secure-gateway/api"]
