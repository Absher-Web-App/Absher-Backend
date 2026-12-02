FROM node:24-alpine AS web-build
WORKDIR /app
COPY --from=frontend package.json package-lock.json ./
RUN npm ci
COPY --from=frontend index.html vite.config.ts tsconfig*.json ./
COPY --from=frontend public ./public
COPY --from=frontend src ./src
ENV VITE_API_BASE_URL=""
RUN npm run build

FROM node:24-alpine AS dashboard-build
WORKDIR /app
COPY --from=frontend dashboard/package.json dashboard/package-lock.json ./
RUN npm ci
COPY --from=frontend dashboard/index.html dashboard/vite.config.ts dashboard/tsconfig*.json ./
COPY --from=frontend dashboard/public ./public
COPY --from=frontend dashboard/src ./src
ENV VITE_API_BASE_URL=/v1
RUN npm run build

FROM nginx:1.27-alpine AS static-site
COPY nginx.conf /etc/nginx/conf.d/default.conf

FROM static-site AS web
COPY --from=web-build /app/dist/ /usr/share/nginx/html/

FROM static-site AS dashboard
COPY --from=dashboard-build /app/dist/ /usr/share/nginx/html/
