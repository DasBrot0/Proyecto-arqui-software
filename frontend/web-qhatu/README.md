# Web Qhatu

Web Qhatu: aplicación de compradores y vendedores (React + TypeScript, PWA responsive).

- Contenedor C4: Web Qhatu (documentación 6.2).
- Usuarios: compradores y vendedores.
- Inicia sesión en Amazon Cognito y consume las APIs por el API Gateway con el JWT.
- PWA: `public/manifest.webmanifest` (el service worker se agregará después).

## Estructura

- `src/paginas/`: pantallas.
- `src/componentes/`: componentes reutilizables.
- `src/servicios/`: clientes de las APIs.

## Ejecutar

```bash
npm install          # desde la raíz del repositorio
npm run dev -w @qhatu/web-qhatu
```

## Implementado (entrega 2)

Pantallas mínimas de la compra protegida, en capas `paginas` → `componentes` → `servicios` (MVVM: componentes = vista, `hooks/useConsulta` = estado, `servicios/api.ts` = modelo):

- Búsqueda (`GET /v1/busqueda`, svc-busqueda), con «¿Quisiste decir…?». Si OpenSearch no responde, la búsqueda degrada en cascada y `componentes/aviso-busqueda.tsx` muestra un aviso según el `modo` de la respuesta: resultados guardados (`cache`), búsqueda básica (`basico`) y, cuando vuelve, «La búsqueda completa volvió». Si fallan todos los niveles (503), el árbol de categorías (`navegacion-categorias.tsx`). Ver [docs/busqueda/README.md](../../docs/busqueda/README.md).
- Ficha de producto (`GET /v1/productos/:id`, svc-catalogo con Cache-Aside) y agregar al carrito.
- Carrito agrupado por vendedor y checkout (`POST /v1/pedidos` con `Idempotency-Key`); si el precio o el stock cambiaron, el servidor responde 409 y se avisa.

En desarrollo, `vite.config.ts` redirige cada ruta `/v1` al servicio de `docker compose --profile app` y el usuario se envía en `X-Usuario-Id` (en AWS lo hace el API Gateway tras validar el JWT de Cognito). `VITE_API_URL` cambia la URL base.
