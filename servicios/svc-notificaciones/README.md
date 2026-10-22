# svc-notificaciones

Worker que envía las notificaciones de cambio de estado por WhatsApp y correo, con colas separadas para mensajes transaccionales y de campaña. Reintenta si los proveedores no responden.

- **Módulo:** Carrito, Pedidos y Notificaciones (diagrama de contenedores 6.2, componentes en 6.3).
- **Base de datos:** esquema propio `notificaciones` dentro de la base `pedidos` del módulo, con su propio usuario, para el registro de envíos (ADR-PED-01).
- **Tecnología:** Node.js 22 + TypeScript; worker sin HTTP.

## Eventos

Publica:

- Ninguno

Consume:

- Eventos de los demás módulos (PagoConfirmado, EntregaConfirmada, etc.)

Los esquemas están en `contratos/eventos/`.

## APIs

No expone APIs: es un worker sin HTTP.

## Estructura

`src/config` (variables de entorno), `src/api` (controladores y middlewares), `src/dominio` (entidades, reglas y casos de uso), `src/adaptadores/entrada` (consumidores AMQP), `src/adaptadores/salida` (repositorios, clientes y terceros), `src/salud`.

## Ejecutar

```bash
docker compose up -d                 # desde la raíz: dependencias locales
cp servicios/svc-notificaciones/.env.example servicios/svc-notificaciones/.env
npm install                          # desde la raíz
npm run dev -w @qhatu/svc-notificaciones
```

Pruebas: `npm test -w @qhatu/svc-notificaciones`. Imagen: `docker build -t svc-notificaciones servicios/svc-notificaciones`.
