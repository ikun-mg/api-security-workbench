FROM node:24.13.0-bookworm-slim AS build
WORKDIR /workspace
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/harness/package.json apps/harness/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm install --global npm@11.19.1 --no-audit --no-fund \
    && npm ci --no-audit --no-fund
COPY apps/web apps/web
RUN npm run build --workspace @secure-gateway/web

FROM nginx:1.29.3-alpine
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /workspace/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
