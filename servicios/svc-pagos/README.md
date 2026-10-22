# svc-pagos

Cobros, webhooks de la pasarela, custodia, reembolsos y cuentas bancarias de liquidación. La misma imagen ejecuta los procesos programados (`pagos-procesos`): liberación, conciliación, liquidación y facturación, en `src/procesos/`.

- **Módulo:** Pagos y Liquidaciones (diagrama de contenedores 6.2, componentes en 6.3).
- **Base de datos:** pagos (instancia propia).
- **Tecnología:** Node.js 22 + TypeScript + Express; expone `GET /salud` para el ALB.

## Eventos

Publica:

- PagoConfirmado
- PagoRechazado
- CuentaBancariaCambiada

Consume:

- EntregaConfirmada
- DisputaResuelta
- PedidoCancelado

Los esquemas están en `contratos/eventos/`.

## APIs

Expone `POST /v1/cobros` (`contratos/apis/cobros.v1.yaml`, con cabecera `Idempotency-Key`) y recibe los webhooks firmados de la pasarela por el API Gateway.

## Estructura

`src/config` (variables de entorno), `src/api` (controladores y middlewares), `src/dominio` (entidades, reglas y casos de uso), `src/adaptadores/entrada` (consumidores AMQP), `src/adaptadores/salida` (repositorios, clientes y terceros), `src/salud`.

## Ejecutar

```bash
docker compose up -d                 # desde la raíz: dependencias locales
cp servicios/svc-pagos/.env.example servicios/svc-pagos/.env
npm install                          # desde la raíz
npm run dev -w @qhatu/svc-pagos
```

Puntos de entrada adicionales (requieren `npm run build` previo):

- `npm run proceso:liberacion` ejecuta `src/procesos/liberacion.ts` (pagos-procesos, liberación de fondos al vencer el periodo de reclamo).
- `npm run proceso:conciliacion` ejecuta `src/procesos/conciliacion.ts` (pagos-procesos, conciliación diaria con la pasarela).
- `npm run proceso:liquidacion` ejecuta `src/procesos/liquidacion.ts` (pagos-procesos, liquidación semanal a vendedores).
- `npm run proceso:facturacion` ejecuta `src/procesos/facturacion.ts` (pagos-procesos, comprobantes de comisiones).

Pruebas: `npm test -w @qhatu/svc-pagos`. Imagen: `docker build -t svc-pagos servicios/svc-pagos`.
