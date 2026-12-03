# syntax=docker/dockerfile:1
# Frontend (web-qhatu o backoffice) para el entorno local: build de Vite servido por nginx.
# nginx hace además de API Gateway local (/v1/* -> servicio), con la configuración montada
# desde infra/local/nginx/<app>.conf en docker-compose.yml. En AWS el build se publica en
# S3 + CloudFront y las APIs van por Amazon API Gateway.
#   docker build -f frontend/Dockerfile --build-arg APP=web-qhatu -t qhatu/web-qhatu .
ARG APP=web-qhatu

FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS build
ARG APP
WORKDIR /app
COPY package.json package-lock.json ./
COPY frontend/${APP}/package.json frontend/${APP}/
RUN npm ci -w @qhatu/${APP} --ignore-scripts --no-audit --no-fund
COPY frontend/${APP} frontend/${APP}
# URL del canal en vivo vista desde el navegador del host (svc-tiempo-real publica 3010)
ARG VITE_WS_URL=ws://localhost:3010
ENV VITE_WS_URL=${VITE_WS_URL}
RUN npm run build -w @qhatu/${APP}

FROM nginx:1.27-alpine AS runtime
ARG APP
COPY --from=build /app/frontend/${APP}/dist /usr/share/nginx/html
EXPOSE 80
