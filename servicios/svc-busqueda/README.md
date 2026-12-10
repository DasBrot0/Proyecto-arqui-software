# svc-busqueda

Búsqueda por texto con filtros, orden, conteos por categoría y sugerencias sobre el índice `productos` de OpenSearch. Tolera errores de tipeo, tildes y palabras incompletas, y propone «¿Quisiste decir…?». Si el índice falla, degrada en cascada (copia en caché → búsqueda básica en PostgreSQL → 503) sin afectar al resto del sistema. Diseño completo: [docs/busqueda/README.md](../../docs/busqueda/README.md).

- **Módulo:** Catálogo y Búsqueda (contenedores 6.2, componentes 6.3).
- **Base de datos:** ninguna; el índice (alias `productos`) es una copia de solo lectura reconstruible desde `svc-catalogo`.
- **Tecnología:** Node.js 22 + TypeScript + Express.

## Patrones y componentes

- **Capas con puertos:** `src/dominio` (consulta, estrategias de orden, casos de uso `Buscador` e `Indexador`, puertos `IndiceProductos` y `FuenteCatalogo`) ← adaptadores de OpenSearch, memoria y REST.
- **Publicar-suscribir:** el indexador consume `ProductoActualizado.v1` de la cola `busqueda.producto-actualizado` (con DLQ), valida el evento contra su contrato, trae el documento de la API interna de `svc-catalogo` y lo indexa o lo quita si ya no es visible. La **versión externa** del documento hace que un evento duplicado o tardío no sobrescriba uno más nuevo (consumidor idempotente sin tabla).
- **Interruptor de circuito** (`opossum`, `indice-con-interruptor.ts`): 800 ms por consulta (150 ms las sugerencias); si falla la mitad de las solicitudes deja de llamar a OpenSearch hasta que se recupere (prueba cada 30 s). Métrica `busqueda_modo_degradado`.
- **Degradación en cascada** (ESC-CAT-01; `Buscador` en `dominio/casos-uso.ts`): si OpenSearch no responde, (2) la copia del mismo resultado guardada en Redis en los últimos 30 min (`cache/cache-resultados.ts`), (3) la búsqueda básica de `svc-catalogo` sobre PostgreSQL (`rest/cliente-busqueda-basica.ts`, con su propio interruptor) y (4) `503 {modo: 'degradado'}` con `Retry-After: 30`. El campo `modo` de la respuesta (`completo`, `cache` o `basico`) le dice a la web qué aviso mostrar. Métrica `busqueda_degradada_total{nivel}`.
- **Búsqueda tolerante** (`indice-opensearch.ts`): analizadores sin tildes, búsqueda difusa (`fuzziness: AUTO`), prefijo de la última palabra y *phrase suggester* para `sugerenciaCorreccion`. El mapeo lleva `_meta.version`; si el índice tiene una versión anterior, se reconstruye solo al arrancar.
- **Estrategias de orden** registradas por nombre: `relevancia`, `precio_asc`, `precio_desc`, `mas_vendidos`.
- **Embeddings (ADR-CAT-10, pipe-and-filter):** al indexar, el texto del producto (título, descripción y categoría) pasa por el puerto `GeneradorEmbeddings` (adaptadores Amazon Bedrock Titan Text Embeddings v2 y simulado determinista por hash, 1024 dimensiones) y se guarda en el campo `embedding` (`knn_vector`, HNSW coseno, motor Lucene). Si el generador falla o tarda más de 2 s, el producto se indexa sin vector (métrica `busqueda_embeddings_total{resultado="error"}`). Si el índice existe con el mapeo anterior, al arrancar se reconstruye en segundo plano.
- **Búsqueda híbrida y similares:** `modo=hibrido` combina el texto con una consulta k-NN sobre el embedding del texto buscado y los mismos filtros; `/similares` usa k-NN con el embedding del producto o `more_like_this` si no lo tiene. El vector nunca sale en las respuestas.
- **Reconstructor:** crea un índice nuevo con toda la exportación paginada del catálogo y cambia el alias al terminar, sin cortar la búsqueda.

## API

| Método y ruta | Descripción |
| --- | --- |
| `GET /v1/busqueda?q=&categoria=&precioMin=&precioMax=&orden=&pagina=` | Resultados (24 por página), total, conteo por categoría, `modo` (`completo`, `cache` o `basico`) y, si corresponde, `sugerenciaCorreccion`. 503 solo si fallan todos los niveles de la cascada. Opcionales: `modo=hibrido`, `soloConStock=true`, `limite` (1 a 24). |
| `GET /v1/busqueda/productos/{productoId}/similares?limite=` | Hasta 10 productos similares (sin el propio ni los no disponibles); 404 si no está indexado. |
| `GET /v1/sugerencias?q=` | Autocompletado desde el tercer carácter. |
| `POST /v1/interno/reconstruccion` | Reconstruye el índice (`X-Rol: admin-catalogo`). |
| `GET /salud`, `GET /metricas` | Health check y métricas Prometheus. |

## Variables

`PORT`, `RABBITMQ_URL`, `OPENSEARCH_URL` (sin ella usa un índice en memoria, solo demo), `CATALOGO_URL` (exportación y búsqueda básica), `REDIS_URL` (copia de los resultados; sin ella, en memoria), `GENERADOR_EMBEDDINGS` (`simulado` por defecto o `bedrock`), `BEDROCK_EMBEDDINGS_MODELO_ID` (por defecto `amazon.titan-embed-text-v2:0`), `CONTRATOS_DIR` (opcional). Ver `.env.example`. Contrato: `contratos/apis/busqueda.v1.yaml`.

## Ejecutar

```bash
docker compose up -d opensearch rabbitmq redis   # desde la raíz
npm run dev -w @qhatu/svc-busqueda
```

Pruebas: `npm test -w @qhatu/svc-busqueda` (unitarias con índice en memoria y cliente OpenSearch simulado; API con supertest; cascada en `test/integracion/degradacion.test.ts`). `test/integracion/opensearch.test.ts` prueba la búsqueda tolerante contra OpenSearch real si responde en `localhost:9200` (si no, se salta).
