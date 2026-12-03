# svc-asistente

Asistente de compra de la Web Qhatu (RAG agéntico con MCP, ADR-ASI-01): recibe una consulta en lenguaje natural y responde con productos reales y vigentes del catálogo y el motivo de cada uno. El agente (modelo de lenguaje + cliente MCP) decide qué herramientas de `catalogo-mcp` llamar.

- **Módulo:** Asistente de compra (tema individual 2 de SANTIN; 8.4, componentes en 10.3).
- **Base de datos:** ninguna. Redis solo para el límite por usuario (`asi:`).
- **Tecnología:** Node.js 22 + TypeScript + Express, `@modelcontextprotocol/sdk` (cliente) y `@aws-sdk/client-bedrock-runtime` (API Converse con *tool use*).

## Capas y puertos

- `src/dominio/agente.ts`: caso de uso `AgenteCompra` (ciclo modelo ↔ herramientas y controles). No conoce Bedrock, MCP, HTTP ni Redis.
- Puertos (`src/dominio/puertos.ts`): `ModeloLenguaje`, `HerramientasCatalogo`, `CatalogoVigente`, `LimitadorConsultas`.
- Adaptadores (`src/adaptadores/salida`): `ModeloBedrock` y `ModeloSimulado` (determinista: elige herramientas con reglas a partir del mensaje, para que el flujo completo funcione sin AWS), `ClienteMcpCatalogo` (Streamable HTTP, una sesión por consulta), `ClienteCatalogoVigente` (lote `POST /v1/precios-stock/consultas`), `LimitadorRedis` y `LimitadorMemoria`.

## Controles (8.4)

| Control | Implementación |
| --- | --- |
| Interruptor | `ASISTENTE_HABILITADO=false` → `503` antes de tocar Redis o el modelo. |
| Límite por usuario | `asi:limite:{usuarioId}` con `INCR` + `EXPIRE 60`; la consulta 11 del minuto → `429` con `Retry-After: 60`. Si Redis falla, deja pasar (fail-open) y cuenta `asistente_limitador_fallas_total`. |
| Tope de herramientas | Máximo 5 `tools/call` por consulta; al llegar a 5 se pide la respuesta final sin más herramientas (las llamadas sobrantes reciben un resultado de error). |
| Tiempo límite | Un `AbortController` de 15 s cubre todo el ciclo → `504`. |
| Validación de productos | Solo UUID válidos, sin repetir, máximo 10, que `svc-catalogo` confirme como existentes y no `no_disponible`; los demás se descartan (`asistente_productos_descartados_total`). Si `svc-catalogo` no responde, no se muestra ningún producto. |
| Solo lectura | Las únicas herramientas son las 4 de `catalogo-mcp`; una herramienta desconocida no se ejecuta. |

Trazabilidad: cada consulta tiene un `consultaId` (cabecera `X-Correlation-Id` de la respuesta) que viaja a `catalogo-mcp` y a las APIs internas. Los logs registran el usuario como hash, la longitud del mensaje (nunca el texto), las herramientas con sus argumentos y el resultado. Métricas: `asistente_consultas_total{resultado}`, `asistente_herramientas_total{herramienta}`, `asistente_productos_descartados_total`, `asistente_duracion_segundos` (alarma si el p95 supera 8 s) y `asistente_tokens_total{tipo}`.

## API

| Método y ruta | Descripción |
| --- | --- |
| `POST /v1/asistente/consultas` | `{ mensaje }` (1 a 500 caracteres) con `X-Usuario-Id` → `{ respuesta, productos: [{ productoId, motivo }], herramientasUsadas }`. `400`, `401`, `429`, `503`, `504`. Contrato: `contratos/apis/asistente.v1.yaml`. |
| `GET /salud`, `GET /metricas` | Health check y métricas Prometheus. |

## Variables

`PORT`, `MODELO_LENGUAJE` (`simulado` por defecto o `bedrock`), `BEDROCK_MODELO_ID` (por defecto `anthropic.claude-opus-5-5`; en sa-east-1 puede ser un perfil de inferencia entre regiones), `ASISTENTE_HABILITADO`, `CATALOGO_MCP_URL` (`http://catalogo-mcp:9200/mcp`), `CATALOGO_URL`, `REDIS_URL`. Con Bedrock, las credenciales vienen del rol IAM de la tarea (`bedrock:InvokeModel` solo sobre su modelo). Ver `.env.example`.

## Ejecutar

```bash
docker compose --profile app up -d --build      # desde la raíz; el asistente queda en el puerto 3008
curl -X POST localhost:3008/v1/asistente/consultas -H 'X-Usuario-Id: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' \
  -H 'content-type: application/json' -d '{"mensaje":"algo de alpaca, menos de S/ 100"}'
```

Pruebas: `npm test -w @qhatu/svc-asistente` (agente con el modelo simulado y con modelos guionados para los controles, adaptador de Bedrock con cliente simulado, cliente MCP contra un servidor MCP real y API con supertest). Imagen (contexto en la raíz): `docker build -f servicios/svc-asistente/Dockerfile -t qhatu/svc-asistente .`.
