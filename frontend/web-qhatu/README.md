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
