# svc-pagos

Cobros, webhooks de la pasarela, custodia (retención por subpedido), reembolsos y libro mayor del pago protegido. La misma imagen ejecuta los procesos programados (`pagos-procesos`): liberación, conciliación, liquidación y facturación, en `src/procesos/`.

- **Módulo:** Pagos y Liquidaciones (diagrama de contenedores 6.2, componentes en 6.3).
- **Base de datos:** pagos (instancia propia), migraciones en `migraciones/` aplicadas al arrancar.
- **Tecnología:** Node.js 22 + TypeScript + Express; `GET /salud` para el ALB y `GET /metricas` (Prometheus).

## Patrones

- **Capas con inversión de dependencias (hexagonal):** `api` → `dominio` (entidades, casos de uso y puertos `PasarelaPagos`, `ProveedorFacturacion`, `UnidadDeTrabajo` y repositorios) ← `adaptadores` (PostgreSQL, memoria, pasarela simulada / Mercado Pago, facturación simulada, AMQP). El dominio no importa adaptadores.
- **Publicar-suscribir con outbox e idempotencia:** los eventos se escriben en `outbox` en la misma transacción que el cambio y el publicador los envía a `qhatu.eventos`; cada evento consumido se registra en `evento_procesado` dentro de la misma transacción que el movimiento contable (ADR-TAC-PAG-10).
- **Choreography:** no hay orquestador; Pagos reacciona a `EntregaConfirmada`, `DisputaAbierta`, `DisputaResuelta` y `PedidoCancelado` y publica sus propios hechos.
- **Compensating Transaction:** cuando un subpedido ya cobrado se cancela o una disputa se resuelve a favor del comprador, se registra un paso en `compensaciones` (`PENDIENTE` → `EJECUTADA`; mientras falle sigue `PENDIENTE` y se reintenta con la misma clave hasta `MAX_INTENTOS_COMPENSACION`, y al agotarlos queda `FALLIDA` con un log de error para la alarma y revisión manual). La ejecución reembolsa en la pasarela con la clave idempotente `reembolso:<subpedidoId>`, anula la retención en el libro mayor (custodia → reembolsos) o, si el dinero ya pasó al vendedor, registra un ajuste negativo en su saldo que descuenta la siguiente liquidación; al terminar publica `ReembolsoEmitido`. Ejecutarla dos veces nunca reembolsa dos veces.

## APIs

| Método y ruta | Descripción |
| --- | --- |
| `POST /v1/cobros` | Inicia el cobro (`contratos/apis/cobros.v1.yaml`). Cabecera `Idempotency-Key` (= `pedidoId`). `201` cobro nuevo, `200` misma clave y mismo contenido (mismo cobro), `409` misma clave con otro contenido, `400` inválido. Acepta `subpedidos` para retener por subpedido. |
| `GET /v1/cobros/:id` | Estado del cobro. |
| `POST /v1/webhooks/pasarela` | Webhook de la pasarela (ESC-PAG-06). Cabeceras `x-signature: ts=<s>,v1=<hex>` y `x-request-id`; `v1` = HMAC-SHA256 de `id:<referencia>;request-id:<x-request-id>;ts:<ts>;` con `PASARELA_SECRETO_WEBHOOK` (esquema de Mercado Pago). La verifica el adaptador (`verificarWebhook` del puerto). Firma inválida o `ts` a más de 5 min → `401` con `motivo` y métrica `pagos_webhooks_rechazados_total{motivo}`. Cuerpo `{ "referencia": "..." }` (simulada); el estado se confirma consultando a la pasarela. |
| `GET /v1/retenciones/:subpedidoId` | Estado de la custodia de un subpedido. |
| `GET /v1/compensaciones?estado=` | Seguimiento de las compensaciones (back-office). |

## Eventos

Publica (outbox): `PagoConfirmado` (con `items` opcionales para que Catálogo descuente stock), `PagoRechazado`, `ReembolsoEmitido` (nuevo). `CuentaBancariaCambiada` está en el contrato pero aún no se implementa la gestión de cuentas.

Consume, en la cola durable `pagos.eventos` (DLQ `pagos.eventos.dlq`):

| Evento | Efecto |
| --- | --- |
| `EntregaConfirmada` | Inicia el periodo de reclamo (`reclamo_hasta = entregadoEn + DIAS_PERIODO_RECLAMO`), una sola vez (ESC-PAG-10). |
| `DisputaAbierta` | Suspende la liberación (`RETENIDA` → `EN_DISPUTA`). |
| `DisputaResuelta` | `a_favor_vendedor`: reanuda; `a_favor_comprador`: compensación total; `parcial`: compensación de `montoReembolso` y el resto se libera. |
| `PedidoCancelado` | Sin pago confirmado: cancela cobro y retenciones. Con pago: compensación total de cada subpedido. |

## Tablas

`cobros` (`idempotency_key` única), `retenciones`, `asientos` y `movimientos` (doble entrada en céntimos, trigger que exige que cada asiento sume cero), `comisiones` (categoría, tasa, vigencia; semilla `general` 10%), `cuentas_bancarias` (mínima), `compensaciones`, `liquidaciones` y `liquidacion_detalle`, `comprobantes`, `conciliaciones` y `conciliacion_diferencias`, `evento_procesado`, `outbox`.

Cuentas del libro mayor: `pasarela`, `custodia`, `vendedor:<id>`, `comisiones`, `reembolsos`, `transferencias`.

## Procesos (`pagos-procesos`)

Cada uno corre una vez y termina (EventBridge Scheduler). Los eventos que generan quedan en el outbox y los publica `svc-pagos`.

- `npm run proceso:liberacion`: reintenta compensaciones pendientes y libera los subpedidos con el periodo de reclamo vencido sin disputa (custodia → saldo del vendedor menos comisión → comisiones); deja el comprobante de la comisión pendiente.
- `npm run proceso:liquidacion`: genera una orden de transferencia por vendedor con saldo positivo (lotes de 500); los saldos negativos (ajustes) se arrastran.
- `npm run proceso:conciliacion`: compara el reporte de la pasarela del día anterior (o `FECHA_CONCILIACION`) con los cobros confirmados y guarda las diferencias. Con la pasarela simulada el reporte solo existe en memoria del proceso, por lo que fuera de las pruebas reporta los cobros como `FALTA_EN_PASARELA`.
- `npm run proceso:facturacion`: emite los comprobantes con `ProveedorFacturacion` (adaptador simulado) y reintenta los fallidos.

## Variables de entorno

`PORT`, `DATABASE_URL`, `RABBITMQ_URL`, `CONTRATOS_DIR` (opcional), `PASARELA_ADAPTADOR` (`simulada` | `mercadopago`), `PASARELA_SECRETO_WEBHOOK`, `PASARELA_SIMULADA_RESULTADO`, `PASARELA_SIMULADA_WEBHOOK_URL`, `MERCADOPAGO_ACCESS_TOKEN`, `DIAS_PERIODO_RECLAMO` (7), `TASA_COMISION_POR_DEFECTO` (0.10), `INTERVALO_COMPENSACIONES_MS`, `INTERVALO_VERIFICACION_MS`, `MAX_INTENTOS_COMPENSACION`, `FECHA_CONCILIACION`, `PASARELA_SIMULADA_RETRASO_COBRO_MS` (0), `COBRO_TIEMPO_LIMITE_MS` (10000), `COBRO_TIEMPO_RESPUESTA_MS` (3000), `COBRO_ANTIGUEDAD_VERIFICACION_MS` (30000), `COBRO_TIEMPO_MAXIMO_VERIFICACION_MS` (300000). Ver `.env.example`.

## Ejecutar

```bash
docker compose up -d                 # desde la raíz: dependencias locales
cp servicios/svc-pagos/.env.example servicios/svc-pagos/.env
npm install                          # desde la raíz
npm run dev -w @qhatu/svc-pagos
```

Con la pasarela simulada y `PASARELA_SIMULADA_WEBHOOK_URL`, cada cobro recibe su webhook firmado medio segundo después. Para enviarlo a mano:

```bash
PASARELA_SECRETO_WEBHOOK=cambiar-en-local npm run simular-webhook -w @qhatu/svc-pagos -- sim-<pedidoId> [--antiguedad=600] [--alterar]
```

Pruebas: `npm test -w @qhatu/svc-pagos` (unitarias y de API con adaptadores en memoria; la de PostgreSQL se salta si la base no responde). Imagen (contexto en la raíz del monorepo): `docker build -f servicios/svc-pagos/Dockerfile -t qhatu/svc-pagos .`.
