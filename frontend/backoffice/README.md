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
