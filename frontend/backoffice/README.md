# Back-office

Back-office: aplicación del personal interno (React + TypeScript).

- Contenedor C4: Back-office (documentación 6.2).
- Usuarios: personal interno (cada pantalla exige el grupo de Cognito correspondiente).
- Inicia sesión en Amazon Cognito y consume las APIs por el API Gateway con el JWT.

## Estructura

- `src/paginas/`: pantallas.
- `src/componentes/`: componentes reutilizables.
- `src/servicios/`: clientes de las APIs.

## Ejecutar

```bash
npm install          # desde la raíz del repositorio
npm run dev -w @qhatu/backoffice
```

## Implementado (entrega 2)

Bandeja del analista de disputas (`src/paginas/PaginaDisputas.tsx` → `src/componentes/FilaDisputa.tsx` → `src/servicios/disputas.ts`): lista las disputas abiertas (`GET /v1/disputas`) y las resuelve (`POST /v1/disputas/:id/resolucion`: a favor del comprador, del vendedor o parcial con monto). La resolución publica `DisputaResuelta` y Pagos libera o reembolsa por su cuenta (Choreography). En desarrollo, `vite.config.ts` redirige `/v1/disputas` a svc-vendedores (puerto 3006) y envía `X-Rol: analista`.
