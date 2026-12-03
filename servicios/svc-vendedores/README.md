# svc-vendedores

Verificación de identidad (RENIEC/SUNAT), reseñas y reputación, y disputas, como tres componentes de una sola unidad con 2 instancias (ADR-VEN-01). Evidencias en S3 (solo se guarda su referencia) y clave de cifrado en Secrets Manager.

- **Módulo:** Vendedores, Reputación y Disputas (diagrama de contenedores 6.2, componentes en 6.3).
- **Base de datos:** vendedores.
- **Tecnología:** Node.js 22 + TypeScript + Express; expone `GET /salud` para el ALB y `GET /metricas` (Prometheus).

## Patrones

- **Choreography** (patrón cloud del módulo): no hay orquestador. Las disputas avanzan por eventos: `EntregaConfirmada` (Logística) habilita la reseña y la disputa; abrir una disputa publica `DisputaAbierta` (Pagos suspende la liberación del subpedido); resolverla publica `DisputaResuelta` (Pagos libera o reembolsa y luego publica `ReembolsoEmitido`). Cada servicio reacciona por su cuenta.
- **Publicar-suscribir** con outbox (el evento se guarda en la misma transacción que la disputa o la suspensión, ADR-TAC-VEN-07) y consumidor idempotente (tabla `evento_procesado`, ADR-TAC-VEN-08).
- **Cache-aside del perfil** (ADR-TAC-VEN-03): `GET /v1/vendedores/:id` lee primero `vendedor:perfil:{vendedorId}` en Redis (TTL 30 s, timeout 50 ms, si Redis falla se lee la base); la clave se invalida al registrar una reseña, al suspender y al revisar un registro observado (`adaptadores/salida/redis/cache-redis.ts`, puerto `CachePerfiles`).
- **Capas con inversión de dependencias** (≈ hexagonal): `api` → `dominio` (casos de uso y puertos `ProveedorIdentidad`, `CifradorDocumentos`, `UnidadDeTrabajo`) ← `adaptadores`.

## Endpoints (`/v1`)

El API Gateway valida el JWT de Cognito y reenvía el usuario en `X-Usuario-Id` y el grupo en `X-Rol` (`analista`). Un recurso de otro usuario responde `404`.

| Método y ruta | Quién | Descripción |
| --- | --- | --- |
| `POST /v1/vendedores` | vendedor | Registro `{nombre, tipoDocumento: DNI\|RUC, numeroDocumento, categoria?}`; responde `202` con estado `PENDIENTE` (RF-VEN-01). El DNI/RUC se guarda cifrado (AES-256-GCM) con índice ciego HMAC para rechazar duplicados (ADR-TAC-VEN-11). |
| `GET /v1/vendedores/yo` | vendedor | Estado de verificación y motivo. |
| `GET /v1/vendedores/:id` | público | Perfil público con reputación (promedio y cantidad). |
| `GET /v1/vendedores/:id/habilitado` | interno | `{puedePublicar}`: solo un vendedor `VERIFICADO` publica (RF-VEN-04). |
| `GET /v1/vendedores/:id/resenas` | público | Últimas reseñas. |
| `GET /v1/vendedores/observados` | analista | Registros con inconsistencias (RF-VEN-03). |
| `POST /v1/vendedores/:id/revision` | analista | `{aprobar, motivo?}` → `VERIFICADO` o `RECHAZADO`. |
| `POST /v1/vendedores/:id/suspension` | analista | `{motivo}` → `SUSPENDIDO` + `VendedorSuspendido` (RF-VEN-10). |
| `POST /v1/resenas` | comprador | `{subpedidoId, calificacion 1-5, comentario?}`; solo subpedidos entregados, una por subpedido y solo su comprador (RF-VEN-05). Actualiza la reputación en la misma transacción (ADR-VEN-05). |
| `POST /v1/disputas` | comprador | `{subpedidoId, motivo, evidencias?: string[]}` dentro del periodo de reclamo (`DIAS_PERIODO_RECLAMO` días desde la entrega) → `DisputaAbierta` (RF-VEN-08). |
| `GET /v1/disputas` | analista | Disputas abiertas. |
| `GET /v1/disputas/:id` | comprador, vendedor o analista | Detalle con mensajes. |
| `POST /v1/disputas/:id/mensajes` | comprador, vendedor o analista | `{texto, evidenciaRef?}`. |
| `POST /v1/disputas/:id/resolucion` | analista | `{resolucion: a_favor_comprador\|a_favor_vendedor\|parcial, montoReembolso?}` → `DisputaResuelta` (RF-VEN-09). |

## Verificación de identidad

El registro queda `PENDIENTE`; una tarea dentro del servicio (cada `INTERVALO_VERIFICACION_MS`) toma los pendientes con `FOR UPDATE SKIP LOCKED` y consulta el puerto `ProveedorIdentidad`. Si coincide → `VERIFICADO`; si no → `OBSERVADO` (revisión manual). Si el proveedor no responde, reintenta con espera creciente (30 s, 1 min, 2 min… hasta 15 min, ADR-TAC-VEN-01). El adaptador actual es simulado (`ProveedorIdentidadSimulado`): un documento que termina en 9 no coincide y `PROVEEDOR_IDENTIDAD_FALLAS` simula caídas.

## Eventos

Publica (outbox, cada 5 s): `DisputaAbierta` (nuevo), `DisputaResuelta`, `VendedorSuspendido`.

Consume: `EntregaConfirmada` en la cola `vendedores.entrega-confirmada` (DLQ `vendedores.entrega-confirmada.dlq`).

Los esquemas están en `contratos/eventos/`; se validan con Ajv al publicar y al consumir.

## Tablas (`migraciones/001_vendedores.sql`, se aplican al arrancar)

`vendedor`, `subpedido_entregado`, `resena`, `reputacion`, `disputa`, `disputa_mensaje`, `outbox`, `evento_procesado` (y `migracion_aplicada`).

## Variables de entorno

`PORT`, `DATABASE_URL`, `RABBITMQ_URL`, `REDIS_URL` (opcional, caché del perfil), `CONTRATOS_DIR`, `CLAVE_MAESTRA_DOCUMENTOS` (solo desarrollo; en producción la clave sale de `SECRETO_CLAVE_MAESTRA` en Secrets Manager), `PROVEEDOR_IDENTIDAD_FALLAS`, `INTERVALO_VERIFICACION_MS`, `INTERVALO_OUTBOX_MS`, `DIAS_PERIODO_RECLAMO` (7 por defecto, igual que svc-pagos). Ver `.env.example`.

## Estructura

`src/config`, `src/api` (rutas y usuario/errores), `src/dominio` (`vendedores.ts`, `resenas.ts`, `disputas.ts`, `modelo.ts`, `puertos.ts`, `eventos.ts`), `src/adaptadores/entrada` (consumidor AMQP), `src/adaptadores/salida` (`postgres/`, `memoria/`, `mensajeria/`, `cifrado/`, `terceros/`), `src/salud`, `migraciones/`.

## Ejecutar

```bash
docker compose up -d                 # desde la raíz: dependencias locales
npm install                          # desde la raíz
export CLAVE_MAESTRA_DOCUMENTOS=solo-desarrollo-cambiar-esta-clave
npm run dev -w @qhatu/svc-vendedores
```

Pruebas: `npm test -w @qhatu/svc-vendedores` (unitarias y de API con adaptadores en memoria; las de PostgreSQL se saltan si la base no responde). Imagen (contexto en la raíz del monorepo): `docker build -f servicios/svc-vendedores/Dockerfile -t qhatu/svc-vendedores .`.
