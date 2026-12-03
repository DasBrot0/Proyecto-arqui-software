# svc-logistica

Cotización de envíos con tarifas por distrito, asignación de courier, guías, seguimiento y confirmación de entregas. La misma imagen ejecuta el importador diario de archivos de couriers (`logistica-importador`).

- **Módulo:** Logística (diagrama de contenedores 6.2, componentes en 6.3).
- **Base de datos:** logistica.
- **Tecnología:** Node.js 22 + TypeScript + Express; expone `GET /salud` para el ALB y `GET /metricas` (Prometheus, incluye `courier_interruptor_abierto`).

## Patrones

- **Strangler Fig** (patrón cloud del módulo, en su forma evolutiva): la columna `modo_integracion` (`ARCHIVO` | `API`) de la tabla `courier` es la marca por courier. La fachada `FachadaCourier` (puerto `Courier`) enruta: los couriers en `API` usan su adaptador y envían estados por webhook; los que siguen en `ARCHIVO` numeran la guía en Qhatu y reportan estados por el importador. Migrar un courier es `PATCH /v1/couriers/:id {modoIntegracion: "API"}`: el importador deja de procesarlo, su webhook se activa y los consumidores siguen recibiendo el mismo `EntregaConfirmada`. Cuando ningún courier quede en `ARCHIVO`, el importador se retira.
- **Pipe-and-Filter** en `logistica-importador`: `descargar` (puerto `FuenteArchivos`) → `parsear` (CSV) → `normalizar` (equivalencias al modelo común) → `persistir/publicar` (mismo caso de uso que el webhook). Ver `src/dominio/importacion.ts`.
- **Interruptor de circuito por courier** (`opossum`, DEC-31: tiempo de espera de 5 s; se abre con 50% de fallas en 60 s y al menos 5 llamadas; prueba a los 60 s) y reasignación al siguiente courier más barato si uno no responde (ESC-LOG-01).
- **Publicar-suscribir** con outbox (`EntregaConfirmada` en la misma transacción que el estado) y consumidores idempotentes (`evento_procesado`).
- **Capas con inversión de dependencias**: `api` → `dominio` (puertos `Courier`, `FuenteArchivos`, `CifradorCampos`, `UnidadDeTrabajo`) ← `adaptadores`.

## Endpoints (`/v1`)

| Método y ruta | Quién | Descripción |
| --- | --- | --- |
| `POST /v1/cotizaciones` | svc-pedidos | `{distritoOrigen, distritoDestino, items}` → `{costo, moneda, plazoDias, courierId}` (`contratos/apis/cotizaciones.v1.yaml`). Usa las tablas `tarifa` y `cobertura` (sin llamar al courier); sin cobertura aplica la `tarifa_respaldo` del distrito; sin respaldo responde `422`. Se estima 1 kg por unidad. |
| `GET /v1/envios/:subpedidoId` | comprador, vendedor o coordinador (`X-Usuario-Id`, `X-Rol`) | Último estado conocido e historial; no expone los datos cifrados del destinatario. |
| `GET /v1/couriers` | coordinador | Couriers con su `modoIntegracion`. |
| `PATCH /v1/couriers/:id` | coordinador | `{modoIntegracion: ARCHIVO\|API}` (Strangler Fig). |
| `POST /v1/webhooks/couriers/:courierId` | courier (vía API Gateway) | Receptor de webhooks (ADR-LOG-02, ADR-TAC-LOG-05): verifica `X-Qhatu-Firma` = HMAC-SHA256(secreto, `X-Qhatu-Timestamp` + "." + cuerpo crudo) en tiempo constante y rechaza marcas de tiempo de más de 5 min (`401`, log con motivo y métrica `webhook_rechazos_total`). Válido → encola en `logistica.estados-courier` (durable, 100 000 máx., `reject-publish` → `503`) y responde `202 {encolado, idNotificacion}`. El Consumidor de estados (prefetch 20) lee el JSON con el adaptador del courier (`courier-andino` usa `{numero_guia, situacion, fecha_hora, prueba}`; los demás `{guia, estado, fecha, evidencia}`), registra `idNotificacion` en `evento_procesado` y aplica el estado; errores definitivos → `logistica.estados-courier.dlq`. |

Estados comunes: `CREADO`, `GUIA_GENERADA`, `RECOGIDO`, `EN_TRANSITO`, `EN_REPARTO`, `ENTREGADO`, `FALLIDO`, `DEVUELTO`, `ANULADO`. Un estado duplicado o tardío (transición no permitida) se ignora sin efectos, por lo que `EntregaConfirmada` se escribe una sola vez. `ENTREGADO` exige evidencia.

## Eventos

Publica (outbox, cada 5 s): `EntregaConfirmada` (incluye `compradorId` cuando se conoce).

Consume:

- `SubpedidoCreado` en `logistica.subpedido-creado`: crea el envío (dirección cifrada por campo) y genera la guía con el courier más barato que cubre el destino; si ninguno responde, queda `CREADO` y se reintenta cada `INTERVALO_REINTENTO_GUIAS_MS`.
- `PedidoCancelado` en `logistica.pedido-cancelado`: compensación, anula los envíos aún no recogidos (`ANULADO`) y avisa al courier; los ya recogidos requieren devolución.

Cada cola tiene su DLQ (`<cola>.dlq`). Los esquemas están en `contratos/eventos/`.

## Tablas (`migraciones/001_logistica.sql`, con datos iniciales)

`courier` (con `modo_integracion`), `cobertura`, `tarifa` (céntimos), `tarifa_respaldo`, `equivalencia_estado`, `transicion_permitida`, `envio`, `estado_envio`, `outbox`, `evento_procesado`. Couriers de ejemplo: `courier-rapido` y `courier-andino` (API, adaptadores simulados) y `courier-provincia` (ARCHIVO, códigos `10`…`60`; tiene adaptador de API simulado para la demo de migración).

## logistica-importador

`npm run importador -w @qhatu/svc-logistica` (tras `npm run build`). Lee `IMPORTADOR_DIRECTORIO/<courierId>/*.csv` (adaptador local; en producción, SFTP + copia en S3) solo de couriers en modo `ARCHIVO`, con cabecera `guia,estado,fecha,evidencia_tipo,evidencia_ref`, aplica cada estado y mueve el archivo a `procesados/`. Imprime un reporte con filas aplicadas, ignoradas y rechazadas.

## Variables de entorno

`PORT`, `DATABASE_URL`, `RABBITMQ_URL`, `CONTRATOS_DIR`, `CLAVE_MAESTRA_DATOS` (solo desarrollo; en producción, `SECRETO_COURIERS` en Secrets Manager), `SECRETOS_WEBHOOK_COURIERS` (`courier=secreto,...`), `COURIERS_PORCENTAJE_FALLAS`, `COURIERS_FALLAS` (por courier: `courier-provincia=100`), `WEBHOOK_VENTANA_SEGUNDOS`, `PREFETCH_ESTADOS`, `INTERVALO_OUTBOX_MS`, `INTERVALO_REINTENTO_GUIAS_MS`, `IMPORTADOR_DIRECTORIO`. Ver `.env.example`.

## Estructura

`src/dominio` (`modelo.ts`, `cotizacion.ts`, `envios.ts`, `importacion.ts`, `puertos.ts`), `src/api` (`rutas.ts`, `webhooks.ts`), `src/adaptadores/entrada` (consumidores AMQP), `src/adaptadores/salida` (`couriers/` con la fachada y los adaptadores, `archivos/`, `postgres/`, `memoria/`, `mensajeria/`, `cifrado/`), `src/composicion.ts` (raíz de composición común), `src/index.ts`, `src/importador.ts`, `migraciones/`.

## Ejecutar

```bash
docker compose up -d                 # desde la raíz: dependencias locales
npm install                          # desde la raíz
export CLAVE_MAESTRA_DATOS=solo-desarrollo-cambiar-esta-clave
export SECRETOS_WEBHOOK_COURIERS=courier-rapido=desarrollo-rapido
npm run dev -w @qhatu/svc-logistica
```

Pruebas: `npm test -w @qhatu/svc-logistica` (unitarias, filtros y tubería del importador, API con adaptadores en memoria; las de PostgreSQL se saltan si la base no responde). Imagen (contexto en la raíz del monorepo): `docker build -f servicios/svc-logistica/Dockerfile -t qhatu/svc-logistica .`.
