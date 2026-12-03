# syntax=docker/dockerfile:1
# Ambassador de svc-notificaciones: sidecar en la misma tarea ECS (localhost:9100).
# Contexto de construcción: la raíz del monorepo (usa el package-lock.json común con npm ci):
#   docker build -f servicios/notificaciones-ambassador/Dockerfile -t qhatu/notificaciones-ambassador .
# Seguridad en contenedores (10.2): base fijada por versión y digest, multi-etapa, npm ci con
# --omit=dev y --ignore-scripts, sin npm/yarn en la imagen final, USER node y HEALTHCHECK.

FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY servicios/notificaciones-ambassador/package.json servicios/notificaciones-ambassador/
RUN npm ci -w @qhatu/notificaciones-ambassador --ignore-scripts --no-audit --no-fund
COPY servicios/notificaciones-ambassador/tsconfig.json servicios/notificaciones-ambassador/
COPY servicios/notificaciones-ambassador/src servicios/notificaciones-ambassador/src
RUN npm run build -w @qhatu/notificaciones-ambassador

FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS runtime
# Parches de Alpine publicados después de la imagen base (Trivy, 10.2)
RUN apk upgrade --no-cache
ENV NODE_ENV=production PORT=9100
WORKDIR /app
COPY package.json package-lock.json ./
COPY servicios/notificaciones-ambassador/package.json servicios/notificaciones-ambassador/
# Solo dependencias de producción; luego se quitan npm, npx, yarn y corepack (no se usan en
# ejecución y son la fuente más común de hallazgos de Trivy en la imagen base)
RUN npm ci -w @qhatu/notificaciones-ambassador --omit=dev --ignore-scripts --no-audit --no-fund \
  && npm cache clean --force \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* /root/.npm
COPY --from=build /app/servicios/notificaciones-ambassador/dist servicios/notificaciones-ambassador/dist
WORKDIR /app/servicios/notificaciones-ambassador
USER node
EXPOSE 9100
# GET /salud del propio servicio (el ALB usa la misma ruta). Los procesos que comparten imagen sin
# HTTP (importador, procesos de pagos) reemplazan esta verificación en su tarea.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||9100)+'/salud').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/index.js"]
