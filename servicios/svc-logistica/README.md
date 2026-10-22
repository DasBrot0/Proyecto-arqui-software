# svc-logistica

Cotización de envíos con tarifas por distrito, asignación de courier, guías, seguimiento y confirmación de entregas. La misma imagen ejecuta el importador diario de archivos de couriers (`logistica-importador`).

- **Módulo:** Logística (diagrama de contenedores 6.2, componentes en 6.3).
- **Base de datos:** logistica.
- **Tecnología:** Node.js 22 + TypeScript + Express; expone `GET /salud` para el ALB.

## Eventos

Publica:

- EntregaConfirmada (con outbox)

Consume:

- SubpedidoCreado
- PedidoCancelado

Los esquemas están en `contratos/eventos/`.

## APIs

Expone la cotización (`contratos/apis/cotizaciones.v1.yaml`) y recibe los webhooks firmados de los couriers a través del API Gateway.

## Estructura

`src/config` (variables de entorno), `src/api` (controladores y middlewares), `src/dominio` (entidades, reglas y casos de uso), `src/adaptadores/entrada` (consumidores AMQP), `src/adaptadores/salida` (repositorios, clientes y terceros), `src/salud`.

## Ejecutar

```bash
docker compose up -d                 # desde la raíz: dependencias locales
cp servicios/svc-logistica/.env.example servicios/svc-logistica/.env
npm install                          # desde la raíz
npm run dev -w @qhatu/svc-logistica
```

Puntos de entrada adicionales (requieren `npm run build` previo):

- `npm run importador` ejecuta `src/importador.ts` (logistica-importador, tarea programada diaria).

Pruebas: `npm test -w @qhatu/svc-logistica`. Imagen: `docker build -t svc-logistica servicios/svc-logistica`.
