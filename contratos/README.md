# Contratos

Contratos entre módulos de Qhatu, versionados con el código (ADR-GLO-03, ADR-TAC-CAT-12). Las pruebas de cada servicio los verifican.

- `eventos/`: JSON Schema (draft 2020-12), uno por evento y versión (`<Evento>.v1.json`). Todos comparten el mismo sobre: `eventId`, `tipo`, `version`, `ocurridoEn`, `productor`, `correlationId` y `datos` (campos propios del evento). Se publican en el exchange `qhatu.eventos` de RabbitMQ.
- `apis/`: esqueletos OpenAPI 3.1 de las APIs REST entre módulos (`precios-stock`, `cotizaciones`, `cobros`).

Reglas: un cambio compatible agrega campos opcionales; un cambio incompatible crea una versión nueva (`v2`) y se mantienen ambas mientras existan consumidores.
