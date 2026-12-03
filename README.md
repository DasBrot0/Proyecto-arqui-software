# Qhatu - Código

Repositorio de código de **Qhatu**, marketplace con pago protegido. Proyecto del curso de Arquitectura de Software (grupo 5). La documentación de arquitectura está en https://github.com/ulima-arqsoft/arqui262-grupo5 (en particular 10.2 Diagrama de contenedores y 11.1 Catálogo de aplicaciones).

Contiene los microservicios del flujo de compra protegida, la Web Qhatu y el back-office, y las aplicaciones de la ampliación (temas individuales 2): el asistente de compra con MCP, la búsqueda híbrida con embeddings y los avisos en vivo por WebSocket.

## Tecnología

Microservicios Node.js 22 + TypeScript + Express en AWS ECS Fargate; RabbitMQ (Amazon MQ) para eventos; PostgreSQL (RDS, una base lógica por servicio); Redis (ElastiCache); OpenSearch; S3; Amazon Bedrock (modelo Claude y Titan Text Embeddings v2); API Gateway WebSocket API. Frontend React + TypeScript (Vite). Monorepo con npm workspaces.

## Aplicaciones

| Aplicación                       | Contenedor C4                         | Tecnología                                         | BD / almacenamiento                      | Carpeta                                          |
| -------------------------------- | ------------------------------------- | -------------------------------------------------- | ---------------------------------------- | ------------------------------------------------ |
| Web Qhatu                        | Web Qhatu                             | React + TypeScript (Vite), PWA responsive          | —                                        | `frontend/web-qhatu/`                            |
| Back-office                      | Back-office                           | React + TypeScript (Vite)                          | —                                        | `frontend/backoffice/`                           |
| Servicio de pedidos              | `svc-pedidos`                         | Node.js + TypeScript + Express                     | PostgreSQL (`pedidos`), Redis            | `servicios/svc-pedidos/`                         |
| Worker de notificaciones         | `svc-notificaciones`                  | Node.js + TypeScript                               | PostgreSQL (`pedidos`)                   | `servicios/svc-notificaciones/`                  |
| Ambassador de notificaciones     | `notificaciones-ambassador` (sidecar) | Node.js + TypeScript + Express                     | —                                        | `servicios/notificaciones-ambassador/`           |
| Servicio de vendedores           | `svc-vendedores`                      | Node.js + TypeScript + Express                     | PostgreSQL (`vendedores`), Redis, S3     | `servicios/svc-vendedores/`                      |
| Servicio de catálogo             | `svc-catalogo`                        | Node.js + TypeScript + Express                     | PostgreSQL (`catalogo`), Redis, S3       | `servicios/svc-catalogo/`                        |
| Worker de cargas masivas         | `svc-catalogo-worker`                 | misma imagen que `svc-catalogo`                    | PostgreSQL (`catalogo`), S3              | `servicios/svc-catalogo/` (`src/worker.ts`)      |
| Servicio de búsqueda             | `svc-busqueda`                        | Node.js + TypeScript + Express                     | OpenSearch (`productos`, con `embedding`) | `servicios/svc-busqueda/`                        |
| Servicio de logística            | `svc-logistica`                       | Node.js + TypeScript + Express                     | PostgreSQL (`logistica`)                 | `servicios/svc-logistica/`                       |
| Importador de couriers           | `logistica-importador`                | misma imagen que `svc-logistica`                   | PostgreSQL (`logistica`), S3             | `servicios/svc-logistica/` (`src/importador.ts`) |
| Servicio de pagos                | `svc-pagos`                           | Node.js + TypeScript + Express                     | PostgreSQL (`pagos`, instancia propia)   | `servicios/svc-pagos/`                           |
| Procesos de pagos                | `pagos-procesos`                      | misma imagen que `svc-pagos`                       | PostgreSQL (`pagos`)                     | `servicios/svc-pagos/` (`src/procesos/`)         |
| Asistente de compra              | `svc-asistente`                       | Node.js + TypeScript + Express, cliente MCP        | Redis (`asi:`)                           | `servicios/svc-asistente/`                       |
| Servidor MCP del catálogo        | `catalogo-mcp`                        | Node.js + TypeScript, MCP (Streamable HTTP)        | —                                        | `servicios/catalogo-mcp/`                        |
| Servicio de tiempo real          | `svc-tiempo-real`                     | Node.js + TypeScript + Express, WebSocket          | Redis (`ws:`)                            | `servicios/svc-tiempo-real/`                     |

## Estructura

```text
.
├── docker-compose.yml     # entorno local completo (ver DESPLIEGUE-LOCAL.md)
├── package.json           # npm workspaces: servicios/*, frontend/*
├── contratos/             # JSON Schema de eventos y OpenAPI de las APIs entre módulos
├── frontend/              # web-qhatu, backoffice
├── servicios/             # svc-pedidos, svc-notificaciones, notificaciones-ambassador,
│                          # svc-vendedores, svc-catalogo, svc-busqueda, svc-logistica,
│                          # svc-pagos, svc-asistente, catalogo-mcp, svc-tiempo-real
├── infra/
│   ├── local/             # bases del PostgreSQL local, nginx (gateway local), archivos de couriers y demos
│   ├── observabilidad/    # Prometheus, Alertmanager y Grafana (demo)
│   └── terraform/         # módulos y entornos (produccion, staging, demo)
├── docs/despliegue/       # guía de despliegue en AWS
└── .github/workflows/     # CI, seguridad de contenedores y despliegue con GitHub Actions
```

Cada servicio tiene la misma estructura interna: `src/{config,api,dominio,adaptadores/entrada,adaptadores/salida,salud}` y `test/{unit,integracion}`.

## Documentación

- [Despliegue local con Docker Compose](DESPLIEGUE-LOCAL.md): sin cuentas de nube; demo por patrón y escenario.
- [Guía de despliegue en AWS](docs/despliegue/README.md): costos, primer despliegue con Terraform, verificación y cómo destruir todo.
- [Contratos](contratos/README.md): eventos y APIs entre módulos.

## Entorno local

**Guía completa: [DESPLIEGUE-LOCAL.md](DESPLIEGUE-LOCAL.md)** (requisitos, puertos, verificación de salud, demo de cada funcionalidad, patrón y escenario, y limitaciones del entorno local frente a AWS).

Todo el sistema corre en Docker Compose sin cuentas de nube: cada servicio administrado de AWS tiene un sustituto local (PostgreSQL, Redis, RabbitMQ y OpenSearch en contenedores; nginx como API Gateway; servidor `ws` en lugar de la WebSocket API; volumen en lugar de S3; adaptadores simulados para SES, WhatsApp, pasarela, couriers y Bedrock). La opción nube no cambia: los mismos puertos se conectan a los servicios de AWS por variables de entorno ([docs/despliegue](docs/despliegue/README.md)).

```bash
docker compose up -d --build                                # todo: infraestructura, servicios y frontend
docker compose up -d postgres redis rabbitmq opensearch     # solo infraestructura (para npm run dev)
```

Web Qhatu en http://localhost:8080 y back-office en http://localhost:8081. Puertos de los servicios: catálogo 3000, pedidos 3002, logística 3004, pagos 3005, vendedores 3006, búsqueda 3007, asistente 3008, tiempo real 3009 (HTTP) y 3010 (WebSocket local: `ws://localhost:3010/?usuarioId=<uuid>`). PostgreSQL 5432, Redis 6379, RabbitMQ 5672 (consola en http://localhost:15672, usuario y clave `qhatu`), OpenSearch 9200. Perfiles opcionales: `observabilidad` (Prometheus, Alertmanager, Grafana) e `importador` (`docker compose --profile importador run --rm logistica-importador`). `docker compose --profile app ...` sigue funcionando (ya no hace falta).

Los contenedores de la aplicación corren como en Fargate: sistema de archivos de solo lectura con `/tmp` efímero, `cap_drop: [ALL]` y `no-new-privileges`. Las imágenes se construyen con el contexto en la raíz del monorepo (`docker build -f servicios/<servicio>/Dockerfile .`) para usar el `package-lock.json` común con `npm ci` y copiar `contratos/eventos`.

## Ejecutar un servicio

```bash
cp servicios/svc-pedidos/.env.example servicios/svc-pedidos/.env
npm run dev -w @qhatu/svc-pedidos      # http://localhost:3000/salud
```

Para todos los workspaces: `npm run build`, `npm test`, `npm run lint`.
