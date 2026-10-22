# svc-vendedores

Verificación de identidad (RENIEC/SUNAT), reseñas y reputación, y disputas, como tres componentes de una sola unidad con 2 instancias. Perfil público en Redis, evidencias en S3 y clave de cifrado en Secrets Manager.

- **Módulo:** Vendedores, Reputación y Disputas (diagrama de contenedores 6.2, componentes en 6.3).
- **Base de datos:** vendedores.
- **Tecnología:** Node.js 22 + TypeScript + Express; expone `GET /salud` para el ALB.

## Eventos

Publica:

- DisputaResuelta
- VendedorSuspendido

Consume:

- EntregaConfirmada

Los esquemas están en `contratos/eventos/`.

## APIs

Expone la API REST `/v1` de vendedores, reseñas, reputación y disputas (por el API Gateway). Publica eventos con patrón outbox.

## Estructura

`src/config` (variables de entorno), `src/api` (controladores y middlewares), `src/dominio` (entidades, reglas y casos de uso), `src/adaptadores/entrada` (consumidores AMQP), `src/adaptadores/salida` (repositorios, clientes y terceros), `src/salud`.

## Ejecutar

```bash
docker compose up -d                 # desde la raíz: dependencias locales
cp servicios/svc-vendedores/.env.example servicios/svc-vendedores/.env
npm install                          # desde la raíz
npm run dev -w @qhatu/svc-vendedores
```

Pruebas: `npm test -w @qhatu/svc-vendedores`. Imagen: `docker build -t svc-vendedores servicios/svc-vendedores`.
