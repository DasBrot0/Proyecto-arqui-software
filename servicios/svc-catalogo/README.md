# svc-catalogo

Fuente de verdad de productos, categorías, moderación, precio y stock. La misma imagen ejecuta el worker de cargas masivas (`svc-catalogo-worker`).

- **Módulo:** Catálogo y Búsqueda (contenedores 6.2, componentes 6.3).
- **Base de datos:** `catalogo` (PostgreSQL) + Redis (prefijo `cat:`, Cache-Aside).
- **Tecnología:** Node.js 22 + TypeScript + Express.

## Patrones implementados

| Patrón | Dónde |
| --- | --- |
| Capas con inversión de dependencias (hexagonal) | `src/api` → `src/dominio` (entidades, reglas, casos de uso y puertos en `dominio/puertos.ts`) ← `src/adaptadores/entrada` (AMQP) y `src/adaptadores/salida` (PostgreSQL, Redis, disco/S3, sanitizador, RabbitMQ). El dominio no importa adaptadores. |
| **Cache-Aside** (patrón cloud del módulo) | `dominio/casos-uso/consultas.ts`: la ficha (`cat:producto:{productoId}`, TTL 60 s) y el árbol de categorías (`cat:categorias`, TTL 600 s) se buscan primero en Redis; si no están, se leen de PostgreSQL y se guardan. Se invalidan en todos los flujos que publican `ProductoActualizado` (edición, stock, suspensión del vendedor) y al cambiar categorías. `adaptadores/salida/redis/cache-redis.ts` aplica un timeout de 50 ms y nunca lanza: si Redis falla se lee de la base (degradación). **Precio y stock no se cachean** (`POST /v1/precios-stock/consultas` siempre lee PostgreSQL, ESC-PED-05). |
| Publicar-suscribir + outbox + consumidores idempotentes | El evento se escribe en `outbox` en la misma transacción que el cambio y `PublicadorOutbox` lo envía a `qhatu.eventos` (`FOR UPDATE SKIP LOCKED`, confirmación del broker). Cada evento consumido se registra en `evento_procesado` en la misma transacción. Los eventos se validan con Ajv contra `contratos/eventos` al publicar y al consumir; los inválidos van a la DLQ. |
| **Pipe-and-filter** (`svc-catalogo-worker`) | `dominio/casos-uso/carga-masiva.ts`: leer CSV → validar → sanitizar/moderar → persistir (lotes de 100 en `carga_fila`, progreso y cancelación) → publicar (productos + `ProductoActualizado` en una sola transacción). |

## API

| Método y ruta | Descripción |
| --- | --- |
| `GET /v1/productos/:id` | Ficha de producto (Cache-Aside). 404 si no existe o no es visible. |
| `POST /v1/productos` | Publica un producto (vendedor en `X-Usuario-Id`). Sanitiza la descripción y aplica la moderación. |
| `PATCH /v1/productos/:id` | Edita precio, stock, título, descripción, atributos o `activo`; 404 si es de otro vendedor. Escribe `ProductoActualizado` e invalida la ficha. |
| `GET /v1/vendedor/productos` | Mis publicaciones (RF-CAT-16). |
| `GET /v1/categorias` | Árbol de categorías (Cache-Aside). |
| `POST /v1/categorias`, `PUT /v1/categorias/:id` | Configurar categorías (`X-Rol: admin-catalogo`); invalida `cat:categorias`. |
| `POST /v1/precios-stock/consultas` | Precio y stock vigentes de hasta 50 productos para Pedidos ([contrato](../../contratos/apis/precios-stock.v1.yaml)), con `vendedorId`. Sin caché. |
| `POST /v1/cargas`, `GET /v1/cargas/:id`, `POST /v1/cargas/:id/cancelacion` | Carga masiva (`{nombre, contenido}` con CSV `titulo,descripcion,precio,stock,categoriaId`), progreso y cancelación. |
| `GET /v1/interno/productos?ids=…` o `?pagina=&tamano=` | Exportación interna para `svc-busqueda` (indexador y reconstrucción del índice). |
| `GET /v1/interno/busqueda-basica?q=&categoria=&precioMin=&precioMax=&soloConStock=&orden=&pagina=&limite=` | Búsqueda básica de respaldo para `svc-busqueda` cuando OpenSearch no responde (ESC-CAT-01, [degradación en cascada](../../docs/busqueda/README.md)). Todas las palabras deben aparecer en el título o la descripción, sin distinguir mayúsculas ni tildes; sin tolerancia a errores de tipeo. Bulkhead de 4 búsquedas simultáneas (si está lleno, `503` con `Retry-After: 5`) y `statement_timeout` de 1.5 s. Métrica `catalogo_busqueda_basica_total{resultado}`. |
| `GET /salud`, `GET /salud/lista`, `GET /metricas` | Health check del ALB, disponibilidad de la base y métricas Prometheus (incluye `cache_operaciones_total`). |

Identidad: el API Gateway valida el JWT de Cognito y reenvía el usuario en `X-Usuario-Id` y el grupo en `X-Rol`.

## Eventos

- Publica (outbox): `ProductoActualizado.v1`.
- Consume: `PagoConfirmado` (descuenta stock según `items`, sin dejarlo negativo) y `PedidoCancelado` (repone lo descontado, con `movimiento_stock`) en la cola `catalogo.stock`; `VendedorSuspendido` (oculta todos sus productos) en `catalogo.vendedor-suspendido`. Cada cola tiene su `<cola>.dlq`.

## Tablas (`migraciones/`)

`categoria`, `producto` (atributos JSONB, `stock >= 0`), `movimiento_stock`, `regla_moderacion`, `carga`, `carga_fila`, `outbox`, `evento_procesado`. `002_datos_demo.sql` carga los productos de la demo. `004_busqueda_basica.sql` crea las extensiones `unaccent` y `pg_trgm`, la función `texto_busqueda()` y el índice de trigramas de la búsqueda básica. Las migraciones se aplican al arrancar.

## Ejecutar

```bash
docker compose up -d postgres redis rabbitmq   # desde la raíz
cp servicios/svc-catalogo/.env.example servicios/svc-catalogo/.env   # y exportar las variables
npm install
npm run dev -w @qhatu/svc-catalogo
npm run build -w @qhatu/svc-catalogo && npm run worker -w @qhatu/svc-catalogo   # svc-catalogo-worker
```

Sin `DATABASE_URL` el servicio arranca en memoria (demo de observabilidad, perfil `observabilidad`). Variables: ver `.env.example` (`PORCENTAJE_FALLAS` simula fallas de la base para probar las alertas; `npm run trafico` genera carga).

Pruebas: `npm test -w @qhatu/svc-catalogo` (unitarias con adaptadores en memoria + API con supertest; umbral de cobertura 80%, ESC-CAT-12). `test/integracion/postgres.test.ts` se salta si no hay PostgreSQL en `DATABASE_URL_PRUEBAS` (por defecto `localhost:5432/catalogo`).
