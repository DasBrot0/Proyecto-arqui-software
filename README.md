# Qhatu - Código

Repositorio de código de **Qhatu**, marketplace con pago protegido. Proyecto del curso de Arquitectura de Software (grupo 5). La documentación de arquitectura está en https://github.com/ulima-arqsoft/arqui262-grupo5 (en particular 6.2 Diagrama de contenedores y 7.1 Catálogo de aplicaciones).

Este repositorio contiene solo la **estructura inicial**: carpetas y proyectos inicializados, sin lógica de negocio.

## Tecnología

Microservicios Node.js 22 + TypeScript + Express en AWS ECS Fargate; RabbitMQ (Amazon MQ) para eventos; PostgreSQL (RDS, una base lógica por servicio); Redis (ElastiCache); OpenSearch; S3. Frontend React + TypeScript (Vite). Monorepo con npm workspaces.

## Aplicaciones

| Aplicación              | Contenedor C4            | Tecnología                               | BD / almacenamiento                      | Carpeta                                              |
| ------------------------ | ------------------------ | ----------------------------------------- | ---------------------------------------- | ---------------------------------------------------- |
| Web Qhatu                | Web Qhatu                | React + TypeScript (Vite), PWA responsive | —                                       | `frontend/web-qhatu/`                              |
| Back-office              | Back-office              | React + TypeScript (Vite)                 | —                                       | `frontend/backoffice/`                             |
| Servicio de pedidos      | `svc-pedidos`          | Node.js + TypeScript + Express            | PostgreSQL (`pedidos`), Redis          | `servicios/svc-pedidos/`                           |
| Worker de notificaciones | `svc-notificaciones`   | Node.js + TypeScript                      | PostgreSQL (`pedidos`)                 | `servicios/svc-notificaciones/`                    |
| Ambassador de notificaciones | `notificaciones-ambassador` (sidecar) | Node.js + TypeScript + Express | — | `servicios/notificaciones-ambassador/` |
| Servicio de vendedores   | `svc-vendedores`       | Node.js + TypeScript + Express            | PostgreSQL (`vendedores`), Redis, S3   | `servicios/svc-vendedores/`                        |
| Servicio de catálogo    | `svc-catalogo`         | Node.js + TypeScript + Express            | PostgreSQL (`catalogo`), S3            | `servicios/svc-catalogo/`                          |
| Worker de cargas masivas | `svc-catalogo-worker`  | misma imagen que `svc-catalogo`         | PostgreSQL (`catalogo`), S3            | `servicios/svc-catalogo/` (`src/worker.ts`)      |
| Servicio de búsqueda    | `svc-busqueda`         | Node.js + TypeScript + Express            | OpenSearch (`productos`)               | `servicios/svc-busqueda/`                          |
| Servicio de logística   | `svc-logistica`        | Node.js + TypeScript + Express            | PostgreSQL (`logistica`)               | `servicios/svc-logistica/`                         |
| Importador de couriers   | `logistica-importador` | misma imagen que `svc-logistica`        | PostgreSQL (`logistica`), S3           | `servicios/svc-logistica/` (`src/importador.ts`) |
| Servicio de pagos        | `svc-pagos`            | Node.js + TypeScript + Express            | PostgreSQL (`pagos`, instancia propia) | `servicios/svc-pagos/`                             |
| Procesos de pagos        | `pagos-procesos`       | misma imagen que `svc-pagos`            | PostgreSQL (`pagos`)                   | `servicios/svc-pagos/` (`src/procesos/`)         |

## Estructura

```text
.
├── docker-compose.yml     # PostgreSQL, Redis, RabbitMQ y OpenSearch (solo desarrollo)
├── package.json           # npm workspaces: servicios/*, frontend/*
├── contratos/             # JSON Schema de eventos y OpenAPI de las APIs entre módulos
├── frontend/              # web-qhatu, backoffice
├── servicios/             # svc-pedidos, svc-notificaciones, svc-vendedores,
│                          # svc-catalogo, svc-busqueda, svc-logistica, svc-pagos
├── infra/
│   ├── local/             # script que crea las bases del PostgreSQL local
│   └── terraform/         # módulos y entornos (staging, produccion)
└── .github/workflows/     # CI con GitHub Actions
```

Cada servicio tiene la misma estructura interna: `src/{config,api,dominio,adaptadores/entrada,adaptadores/salida,salud}` y `test/{unit,integracion}`.

## Entorno local

Requiere Node.js 22 (`nvm use` lee `.nvmrc`) y Docker.

```bash
docker compose up -d     # PostgreSQL (bases pedidos, vendedores, catalogo, logistica y pagos), Redis, RabbitMQ y OpenSearch
npm install              # instala los workspaces
```

Flujo completo de compra protegida (todos los servicios, perfil `app`):

```bash
docker compose --profile app up -d --build
```

Puertos de los servicios: catálogo 3000, pedidos 3002, logística 3004, pagos 3005, vendedores 3006, búsqueda 3007 (el Ambassador escucha en 9100 dentro de la red de `svc-notificaciones`). El importador de couriers se ejecuta con `docker compose --profile importador run --rm logistica-importador`. El perfil `observabilidad` (Prometheus, Alertmanager, Grafana) sigue igual.

Puertos: PostgreSQL 5432, Redis 6379, RabbitMQ 5672 (consola en http://localhost:15672, usuario y clave `qhatu`), OpenSearch 9200.

## Ejecutar un servicio

```bash
cp servicios/svc-pedidos/.env.example servicios/svc-pedidos/.env
npm run dev -w @qhatu/svc-pedidos      # http://localhost:3000/salud
```

Para todos los workspaces: `npm run build`, `npm test`, `npm run lint`.
