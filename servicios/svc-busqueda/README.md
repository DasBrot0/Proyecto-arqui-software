# svc-busqueda

Búsqueda por texto con filtros y sugerencias. Entra en modo degradado (circuit breaker) si el índice falla.

- **Módulo:** Catálogo y Búsqueda (diagrama de contenedores 6.2, componentes en 6.3).
- **Base de datos:** ninguna; usa el índice `productos` de Amazon OpenSearch.
- **Tecnología:** Node.js 22 + TypeScript + Express; expone `GET /salud` para el ALB.

## Eventos

Publica:

- Ninguno

Consume:

- ProductoActualizado

Los esquemas están en `contratos/eventos/`.

## APIs

Expone la API REST `/v1` de búsqueda y sugerencias. Para reconstruir el índice llama a la exportación de `svc-catalogo`.

## Estructura

`src/config` (variables de entorno), `src/api` (controladores y middlewares), `src/dominio` (entidades, reglas y casos de uso), `src/adaptadores/entrada` (consumidores AMQP), `src/adaptadores/salida` (repositorios, clientes y terceros), `src/salud`.

## Ejecutar

```bash
docker compose up -d                 # desde la raíz: dependencias locales
cp servicios/svc-busqueda/.env.example servicios/svc-busqueda/.env
npm install                          # desde la raíz
npm run dev -w @qhatu/svc-busqueda
```

Pruebas: `npm test -w @qhatu/svc-busqueda`. Imagen: `docker build -t svc-busqueda servicios/svc-busqueda`.
