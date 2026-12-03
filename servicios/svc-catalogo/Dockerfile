# syntax=docker/dockerfile:1
# Servicio de catálogo; la misma imagen corre svc-catalogo-worker (node dist/worker.js).
# Contexto de construcción: la raíz del monorepo (usa el package-lock.json común con npm ci):
#   docker build -f servicios/svc-catalogo/Dockerfile -t qhatu/svc-catalogo .
# Seguridad en contenedores (10.2): base fijada por versión y digest, multi-etapa, npm ci con
# --omit=dev y --ignore-scripts, sin npm/yarn en la imagen final, USER node y HEALTHCHECK.

FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY servicios/svc-catalogo/package.json servicios/svc-catalogo/
RUN npm ci -w @qhatu/svc-catalogo --ignore-scripts --no-audit --no-fund
COPY servicios/svc-catalogo/tsconfig.json servicios/svc-catalogo/
COPY servicios/svc-catalogo/src servicios/svc-catalogo/src
RUN npm run build -w @qhatu/svc-catalogo

FROM node:22.23.5-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS runtime
# Parches de Alpine publicados después de la imagen base (Trivy, 10.2)
RUN apk upgrade --no-cache
ENV NODE_ENV=production PORT=3000 CONTRATOS_DIR=/app/contratos/eventos
WORKDIR /app
COPY package.json package-lock.json ./
COPY servicios/svc-catalogo/package.json servicios/svc-catalogo/
# Solo dependencias de producción; luego se quitan npm, npx, yarn y corepack (no se usan en
# ejecución y son la fuente más común de hallazgos de Trivy en la imagen base)
RUN npm ci -w @qhatu/svc-catalogo --omit=dev --ignore-scripts --no-audit --no-fund \
  && npm cache clean --force \
  && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* /root/.npm
COPY --from=build /app/servicios/svc-catalogo/dist servicios/svc-catalogo/dist
COPY servicios/svc-catalogo/migraciones servicios/svc-catalogo/migraciones
COPY contratos/eventos contratos/eventos
WORKDIR /app/servicios/svc-catalogo
USER node
EXPOSE 3000
# GET /salud de svc-catalogo. svc-catalogo-worker (misma imagen, sin HTTP) escribe un latido en
# /tmp en cada ciclo: si el archivo existe, la tarea está sana si se actualizó hace menos de 2 min.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "const f='/tmp/qhatu-worker-latido',fs=require('fs');if(fs.existsSync(f))process.exit(Date.now()-fs.statSync(f).mtimeMs<120000?0:1);fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/salud').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/index.js"]
