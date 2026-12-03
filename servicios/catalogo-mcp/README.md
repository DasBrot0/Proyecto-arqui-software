# catalogo-mcp

Servidor MCP (Model Context Protocol) que expone el catálogo público de Qhatu como herramientas de solo lectura para el asistente de compra (ADR-ASI-01). Cualquier cliente MCP descubre las herramientas con `tools/list` y las ejecuta con `tools/call`.

- **Módulo:** Asistente de compra (tema individual 2 de SANTIN; 8.4, componentes en 10.3).
- **Base de datos:** ninguna; llama a las APIs de `svc-busqueda` y `svc-catalogo`.
- **Tecnología:** Node.js 22 + TypeScript + Express, `@modelcontextprotocol/sdk` (servidor) con transporte *Streamable HTTP* en `/mcp` y esquemas `zod`.
- **Red:** puerto 9200 solo interno (en compose no se publica: el 9200 del host es OpenSearch; en AWS va detrás del ALB interno con la regla `/mcp`, sin ruta en el API Gateway).

## Herramientas

| Herramienta | Argumentos | API |
| --- | --- | --- |
| `buscar_productos` | `texto`, `categoriaId?`, `precioMin?`, `precioMax?` (≥ 0), `soloConStock` (por defecto `true`), `limite` (1 a 10, por defecto 5) | `svc-busqueda`: `GET /v1/busqueda?modo=hibrido` |
| `obtener_producto` | `productoId` (UUID) | `svc-catalogo`: `POST /v1/precios-stock/consultas` (sin caché) |
| `productos_similares` | `productoId`, `limite` (1 a 10) | `svc-busqueda`: `GET /v1/busqueda/productos/{productoId}/similares` |
| `listar_categorias` | — | `svc-catalogo`: `GET /v1/categorias` |

Todas llevan `annotations.readOnlyHint = true`. El SDK valida los argumentos contra el JSON Schema antes de ejecutar (un `limite` de 50 se rechaza sin llamar a las APIs). Los resultados se devuelven como texto JSON compacto (sin HTML ni datos no públicos) y como `structuredContent`. Agregar una herramienta es registrar una más en `src/api/servidor-mcp.ts` (método nuevo en `src/dominio/herramientas.ts`): el asistente la descubre sin cambiar su código (ESC-ASI-01).

Modo sin estado: cada `POST /mcp` crea su servidor y su transporte, así que cualquiera de las tareas detrás del balanceador atiende cualquier llamada (sin sesiones pegajosas); `GET` y `DELETE` de `/mcp` responden `405`. El `X-Correlation-Id` (el `consultaId` del asistente) se propaga a las APIs. Métrica: `mcp_herramientas_total{herramienta,resultado}`.

## Variables

`PORT` (9200 en el contenedor), `BUSQUEDA_URL`, `CATALOGO_URL`. Ver `.env.example`.

## Ejecutar

```bash
docker compose --profile app up -d --build   # desde la raíz; lo usa svc-asistente por la red interna
```

Pruebas: `npm test -w @qhatu/catalogo-mcp` (herramientas y clientes REST con dobles; prueba de protocolo con un cliente MCP real contra el servidor). Imagen (contexto en la raíz): `docker build -f servicios/catalogo-mcp/Dockerfile -t qhatu/catalogo-mcp .`.
