# svc-catalogo

Fuente de verdad de productos, categorías, moderación, precio y stock. Genera URLs prefirmadas de S3. La misma imagen ejecuta el worker de cargas masivas (`svc-catalogo-worker`).

- **Módulo:** Catálogo y Búsqueda (diagrama de contenedores 6.2, componentes en 6.3).
- **Base de datos:** catalogo.
- **Tecnología:** Node.js 22 + TypeScript + Express; expone `GET /salud` para el ALB.

## Eventos

Publica:

- ProductoActualizado (interno del módulo, con outbox)

Consume:

- VendedorSuspendido
- PagoConfirmado

Los esquemas están en `contratos/eventos/`.

## APIs

Expone la API REST `/v1` de productos y categorías, y la API de precio y stock para Pedidos (`contratos/apis/precios-stock.v1.yaml`). Ofrece una exportación para reconstruir el índice de búsqueda.

## Estructura

`src/config` (variables de entorno), `src/api` (controladores y middlewares), `src/dominio` (entidades, reglas y casos de uso), `src/adaptadores/entrada` (consumidores AMQP), `src/adaptadores/salida` (repositorios, clientes y terceros), `src/salud`.

## Ejecutar

```bash
docker compose up -d                 # desde la raíz: dependencias locales
cp servicios/svc-catalogo/.env.example servicios/svc-catalogo/.env
npm install                          # desde la raíz
npm run dev -w @qhatu/svc-catalogo
```

Puntos de entrada adicionales (requieren `npm run build` previo):

- `npm run worker` ejecuta `src/worker.ts` (svc-catalogo-worker, worker de cargas masivas).

Pruebas: `npm test -w @qhatu/svc-catalogo`. Imagen: `docker build -t svc-catalogo servicios/svc-catalogo`.
