# Búsqueda: degradación en cascada y búsqueda tolerante

Este documento describe dos mejoras de la búsqueda de productos (`svc-busqueda`):

1. **Degradación en cascada (ESC-CAT-01, disponibilidad).** Antes, si OpenSearch fallaba, la búsqueda por texto se cortaba (`503`) y la web solo ofrecía navegar por categorías. Ahora hay alternativas intermedias, más lentas o más simples, antes de llegar a ese punto, y la web le dice al comprador qué está viendo.
2. **Búsqueda tolerante en OpenSearch.** Encuentra productos aunque el comprador escriba con errores de tipeo, sin tildes, en plural o con la última palabra incompleta, y propone «¿Quisiste decir…?».

Las dos se complementan: OpenSearch es lo que da la búsqueda "inteligente"; cuando no está, el respaldo en PostgreSQL da una búsqueda **básica** que funciona, pero sin esas capacidades.

---

## 1. Degradación en cascada

### 1.1 Problema

ESC-CAT-01 pide que, si falla el índice de búsqueda, el resto del sistema siga funcionando. La versión anterior lo cumplía con un interruptor de circuito (ADR-TAC-CAT-01): a partir de cierta tasa de fallas respondía `503 {modo: 'degradado'}` y la web mostraba el árbol de categorías. El sistema seguía en pie, pero **el comprador perdía la búsqueda por texto entera**, que es la forma principal de encontrar productos.

La observación de la revisión fue que la búsqueda no debería cortarse del todo: debería haber una alternativa aunque sea más lenta, y la interfaz debería mostrar que se está usando.

### 1.2 Solución: cuatro niveles

Cuando OpenSearch no responde, `svc-busqueda` prueba los siguientes niveles en orden y responde con el primero que funcione. El campo `modo` de la respuesta dice cuál fue.

```
                       ┌──────────────────────────────────────────────┐
 GET /v1/busqueda ───► │ 1. OpenSearch (interruptor, 800 ms)          │──ok──► modo: completo
                       └──────────────────────────────────────────────┘        (y se guarda copia)
                                  │ falla o interruptor abierto
                                  ▼
                       ┌──────────────────────────────────────────────┐
                       │ 2. Copia del mismo resultado en Redis        │──hay─► modo: cache
                       │    (guardada hace < 30 min)                  │
                       └──────────────────────────────────────────────┘
                                  │ no hay copia
                                  ▼
                       ┌──────────────────────────────────────────────┐
                       │ 3. Búsqueda básica en PostgreSQL             │──ok──► modo: basico
                       │    (svc-catalogo, bulkhead + interruptor)    │
                       └──────────────────────────────────────────────┘
                                  │ falla, saturada o interruptor abierto
                                  ▼
                       ┌──────────────────────────────────────────────┐
                       │ 4. 503 + Retry-After: 30                     │──────► navegación por
                       └──────────────────────────────────────────────┘        categorías (como antes)
```

| Nivel | Quién responde | Qué conserva | Qué pierde | Qué ve el comprador |
| --- | --- | --- | --- | --- |
| 1. `completo` | OpenSearch | Todo: relevancia, tolerancia a errores, conteo por categoría, búsqueda híbrida, «¿Quisiste decir…?» | — | Resultados normales, sin aviso |
| 2. `cache` | Redis (copia del resultado completo) | Lo mismo que el nivel 1, pero **solo para búsquedas que alguien hizo en los últimos 30 min** | Frescura: precio y stock pueden haber cambiado (se confirman en el checkout) | Aviso turquesa «Resultados guardados» con la antigüedad de la copia |
| 3. `basico` | PostgreSQL vía `svc-catalogo` | Cualquier búsqueda, con datos al día (es la fuente de verdad) | Tolerancia a errores de tipeo, conteo por categoría, híbrida; la relevancia es aproximada; es más lenta | Aviso ámbar «Búsqueda básica» que explica las limitaciones |
| 4. `503` | — | Navegar por categorías y abrir fichas (svc-catalogo) | La búsqueda por texto | El aviso y el árbol de categorías de antes |

En los niveles 2 y 3 la web vuelve a probar la búsqueda completa cada 30 s en segundo plano. Cuando responde, muestra «La búsqueda completa volvió» con un botón para ver los resultados completos.

### 1.3 Decisiones y alternativas descartadas

**¿Por qué la copia en caché va antes que PostgreSQL?** Cuando existe, la copia es **mejor** que la búsqueda básica: es el resultado completo de OpenSearch, con relevancia, correcciones y conteos, y además es instantánea y no carga la base. Lo que pierde es frescura, y eso está acotado por el TTL de 30 min y porque el checkout siempre vuelve a consultar precio y stock (ESC-PED-05). Las búsquedas más frecuentes son justo las que tienen copia, así que este nivel absorbe la mayor parte del tráfico durante una caída.

**¿Por qué no guardar también los resultados básicos en caché?** La caché solo guarda resultados `completo`. Así, el nivel 2 siempre tiene calidad completa y una búsqueda básica nunca "contamina" la copia.

**¿Por qué la búsqueda básica no tolera errores de tipeo?** PostgreSQL podría hacerlo (`pg_trgm` tiene `similarity()`), pero el respaldo tiene que ser **barato y predecible**, porque se usa justo cuando el sistema está bajo estrés. Se usa `LIKE '%palabra%'` sobre el texto sin tildes, con un índice GIN de trigramas que evita recorrer toda la tabla. La diferencia de calidad es explícita: es la razón de ser de OpenSearch (sección 2).

**Cómo se protege PostgreSQL.** La base de catálogo es la misma que usan la ficha, el checkout (`precios-stock`) y los eventos de pago. Si OpenSearch cae, todo el tráfico de búsqueda sin copia llega a la base. Para que eso no tumbe lo demás:

| Protección | Dónde | Valor |
| --- | --- | --- |
| **Bulkhead (compartimento):** máximo de búsquedas básicas simultáneas; si está lleno, `503` al instante (no se encola) | `svc-catalogo`, `dominio/busqueda-basica.ts` | 4 por instancia |
| **`statement_timeout`** en una transacción de solo lectura: PostgreSQL cancela la consulta en el servidor | `almacen-pg.ts` | 1.5 s |
| **Índice parcial de trigramas**, solo sobre productos visibles | `migraciones/004_busqueda_basica.sql` | — |
| **Límites de la consulta:** hasta 5 palabras de 2 letras o más, 24 resultados por página | `dominio/busqueda-basica.ts` | — |
| **Interruptor propio** en el cliente: si svc-catalogo falla o está saturado, deja de llamarlo por 30 s y pasa directo al nivel 4, en vez de sumar 2.5 s de espera a cada búsqueda | `svc-busqueda`, `cliente-busqueda-basica.ts` | 50% de fallas, mínimo 10 solicitudes |

**Alternativas descartadas:**

- *Índice en memoria dentro de `svc-busqueda`*, cargado desde el catálogo. Ya existe el adaptador `IndiceMemoria`, pero cada instancia tendría que guardar todo el catálogo en RAM y los datos quedarían desactualizados. No escala al volumen objetivo (100,000 productos).
- *Que la web llame directo a svc-catalogo cuando recibe el 503.* Pondría la lógica de degradación en el cliente, con dos contratos distintos que mantener. Con la cascada en el servidor, el contrato es uno solo (`modo`) y cualquier cliente (web, `catalogo-mcp`) se beneficia.
- *Usar el `fallback` de `opossum`.* La cascada está en el caso de uso (`Buscador`) y no en el adaptador: es una regla del dominio (qué alternativa es aceptable y en qué orden), se prueba sin OpenSearch y no mezcla Redis ni HTTP en el adaptador del índice.

### 1.4 Tácticas de arquitectura

| Táctica | Uso |
| --- | --- |
| Degradación (*graceful degradation*) | Los niveles 2 y 3 dan menos funcionalidad en vez de ninguna |
| Interruptor de circuito | Hacia OpenSearch (existente) y hacia la búsqueda básica (nuevo) |
| Bulkhead | Límite de búsquedas básicas simultáneas en svc-catalogo |
| Timeout | 800 ms OpenSearch, 50 ms Redis, 2.5 s cliente de búsqueda básica, 1.5 s `statement_timeout` |
| Caché (última copia buena) | Nivel 2, TTL 30 min |
| Monitoreo | Métricas `busqueda_degradada_total{nivel}` y `catalogo_busqueda_basica_total{resultado}`, más la existente `busqueda_modo_degradado` |

### 1.5 Retroalimentación en la web

Archivo: `frontend/web-qhatu/src/componentes/aviso-busqueda.tsx`.

- **Mientras busca:** «Buscando…». Si pasa más de 1.2 s (OpenSearch no respondió a tiempo y el servidor está probando alternativas): «La búsqueda está tardando más de lo normal. Si no responde, usaremos una alternativa más simple…».
- **Modo `cache`:** aviso turquesa «Resultados guardados», con la antigüedad («guardados hace 4 minutos») y la aclaración de que precio y stock se confirman al pagar.
- **Modo `basico`:** aviso ámbar «Búsqueda básica»: puede tardar más, solo encuentra las palabras escritas tal cual y el orden es aproximado. Si no hay resultados, el mensaje sugiere revisar cómo está escrita cada palabra.
- **En ambos:** «Volveremos a probar la búsqueda completa automáticamente cada 30 s», con un indicador girando. Cuando vuelve, aviso verde «La búsqueda completa volvió» y el botón «Ver resultados completos». La grilla no cambia sola, para no mover lo que el comprador está mirando.
- **Nivel 4 (`503`):** igual que antes, el árbol de categorías (`navegacion-categorias.tsx`).

Los avisos usan `role="status"` para que los lectores de pantalla los anuncien. Los colores cumplen contraste AA y la animación se desactiva con `prefers-reduced-motion`.

### 1.6 Parámetros

| Parámetro | Valor | Archivo |
| --- | --- | --- |
| Timeout por consulta a OpenSearch | 800 ms | `svc-busqueda/.../indice-con-interruptor.ts` |
| Apertura del interruptor de OpenSearch | 50% de fallas en 10 s, mínimo 20 solicitudes; prueba cada 30 s | ídem |
| TTL de la copia en caché | 30 min | `svc-busqueda/.../cache/cache-resultados.ts` |
| Timeout de Redis | 50 ms (si no responde, se pasa al nivel 3) | ídem |
| Timeout del cliente de búsqueda básica | 2.5 s | `svc-busqueda/.../rest/cliente-busqueda-basica.ts` |
| Búsquedas básicas simultáneas | 4 por instancia de svc-catalogo | `svc-catalogo/.../casos-uso/busqueda-basica.ts` |
| `statement_timeout` de la búsqueda básica | 1.5 s | `svc-catalogo/.../postgres/almacen-pg.ts` |
| Reintento automático en la web | cada `reintentarEn` s (30) | `web-qhatu/.../aviso-busqueda.tsx` |

---

## 2. Búsqueda tolerante en OpenSearch

### 2.1 Qué cambió

Antes, la consulta era un único `multi_match` sobre título y descripción con el analizador `spanish`. Solo encontraba palabras escritas correctamente, salvo plurales y raíces. Ahora aprovecha capacidades de OpenSearch que una búsqueda exacta en base de datos no tiene:

| El comprador escribe | Encuentra | Cómo |
| --- | --- | --- |
| `alpca`, `chomap`, `zapatilas` | Chompa de alpaca, Zapatillas de cuero | Búsqueda difusa (*fuzziness*) |
| `cancion`, `CAFÉ` | Canción criolla…, Café de Villa Rica | Analizador sin tildes (`asciifolding`) |
| `ceramicas` | Cerámica de Chulucanas | Raíces en español (`light_spanish`) |
| `zapati`, `chompa alp` | Zapatillas…, Chompa de alpaca | Prefijo de la última palabra (`search_as_you_type`) |
| `chompa de alpca` | Resultados y «¿Quisiste decir **chompa de alpaca**?» | *Phrase suggester* con `collate` |

### 2.2 Analizadores (mapeo v2)

Archivo: `servicios/svc-busqueda/src/adaptadores/salida/opensearch/indice-opensearch.ts`.

| Analizador | Filtros | Campo | Para qué |
| --- | --- | --- | --- |
| `es_qhatu` | minúsculas → palabras vacías → sin tildes → raíz | `titulo`, `descripcion` | Coincidencia normal: plurales y tildes |
| `es_plegado` | minúsculas → palabras vacías → sin tildes (sin raíz) | `titulo.plegado` | Búsqueda difusa: la distancia de edición se mide sobre la palabra completa. En las raíces, que son más cortas, `AUTO` admitiría menos errores. |
| `es_autocompletar` | minúsculas → sin tildes | `titulo.sugerencia` (`search_as_you_type`) | Autocompletado, palabra incompleta y «¿Quisiste decir…?» |

Las palabras vacías se quitan **antes** de quitar las tildes porque la lista `_spanish_` las tiene con tilde («más», «él»).

### 2.3 La consulta

`consultaPorTexto()` combina cuatro formas de coincidir en un `bool.should`. Basta una, y el `boost` hace que las más exactas salgan primero. Así un error de tipeo nunca le gana a la palabra bien escrita.

| # | Cláusula | Boost | Ejemplo |
| --- | --- | --- | --- |
| 1 | `match_phrase` en el título | 4 | «chompa de alpaca» tal cual |
| 2 | `multi_match` normal (título ×3, descripción) | 2 | «ceramicas» → Cerámica |
| 3 | `multi_match` con `fuzziness: AUTO`, `prefix_length: 1`, `max_expansions: 50` | 1 | «alpca» → alpaca |
| 4 | `bool_prefix` sobre `titulo.sugerencia`, `operator: and` | 0.5 | «chompa alp» |

Con `fuzziness: AUTO`, una palabra de 1 o 2 letras debe ser exacta, una de 3 a 5 letras admite 1 cambio y una más larga admite 2. Con `prefix_length: 1`, la primera letra tiene que coincidir: reduce resultados absurdos y el costo de la consulta.

El autocompletado (`/v1/sugerencias`) también tolera errores en las palabras ya escritas («chomap alp» → «Chompa de alpaca»).

**«¿Quisiste decir…?»:** el *phrase suggester* propone el texto con palabras que existen en los títulos. `collate` descarta las correcciones que no encontrarían ningún producto. La respuesta solo trae `sugerenciaCorreccion` si cambia algo más que mayúsculas o tildes.

### 2.4 Migración del índice

Los analizadores no se pueden agregar a un índice existente. El mapeo lleva `_meta.version` (`VERSION_MAPEO = 2`). Al arrancar, si el índice vigente tiene una versión menor, `svc-busqueda` lo **reconstruye en segundo plano**: crea un índice nuevo, lo carga desde svc-catalogo y cambia el alias al terminar. Mientras tanto, la búsqueda sigue con el índice anterior. No hay que hacer nada a mano. Para forzarlo:

```bash
curl -X POST localhost:3007/v1/interno/reconstruccion -H 'X-Rol: admin-catalogo'
```

---

## 3. Cómo probarlo

### 3.1 Pruebas automáticas

```bash
npm test -w @qhatu/svc-busqueda   # cascada, caché, cliente del respaldo, búsqueda tolerante
npm test -w @qhatu/svc-catalogo   # búsqueda básica y bulkhead
```

| Prueba | Qué verifica |
| --- | --- |
| `svc-busqueda/test/integracion/degradacion.test.ts` | Los 4 niveles de la cascada, la métrica, que un error que no es de disponibilidad (500) no active la cascada, TTL y límite de la caché, que Redis caído no rompa nada, y el interruptor del cliente de búsqueda básica |
| `svc-busqueda/test/integracion/opensearch.test.ts` | Errores de tipeo, tildes, plurales, prefijos, orden exacto-primero y «¿Quisiste decir…?» **contra OpenSearch real** (índice temporal). Se salta si no hay OpenSearch en `localhost:9200`. |
| `svc-busqueda/test/unit/tolerante.test.ts` | El índice en memoria (demo sin OpenSearch) y la detección de un mapeo desactualizado |
| `svc-catalogo/test/integracion/api.test.ts` | Endpoint interno: tildes, todas las palabras, sin tolerancia a errores, filtros, validación y bulkhead (503 + `Retry-After`) |
| `svc-catalogo/test/integracion/busqueda-basica-pg.test.ts` | La consulta SQL, la migración y el índice de trigramas **contra PostgreSQL real**. Se salta si no hay base. |

Para las pruebas con infraestructura real: `docker compose up -d postgres opensearch`. Si hay otro PostgreSQL en el puerto 5432, levanta el contenedor con `POSTGRES_PUERTO=55432` y usa `DATABASE_URL_PRUEBAS=postgres://qhatu:qhatu@localhost:55432/catalogo`.

### 3.2 Demo en local

Con el stack completo arriba (`docker compose up -d`, ver `DESPLIEGUE-LOCAL.md`) y la web en http://localhost:8080:

1. **Búsqueda tolerante:** buscar `alpca` o `chomap` → aparece «Chompa de alpaca». Buscar `chompa de alpca` → «¿Quisiste decir **chompa de alpaca**?».
2. **Preparar la copia:** buscar `chompa` con todo funcionando (queda guardada).
3. **Tirar OpenSearch:** `docker compose stop opensearch`.
4. **Nivel 2:** buscar `chompa` otra vez → aviso turquesa «Resultados guardados hace N minutos», con los mismos resultados.
5. **Nivel 3:** buscar algo que no se buscó antes, por ejemplo `ceramica` → aviso ámbar «Búsqueda básica» con resultados de PostgreSQL. Buscar `ceramika` → sin resultados y el mensaje explica que la búsqueda básica no corrige errores.
6. **Nivel 4:** `docker compose stop svc-catalogo` y buscar algo nuevo → el árbol de categorías de siempre. Las categorías también dependen de svc-catalogo, así que en este caso el árbol tampoco carga: es la caída total.
7. **Recuperación:** `docker compose start svc-catalogo opensearch`. En los modos 2 o 3, a los ~30 s aparece «La búsqueda completa volvió» y el botón «Ver resultados completos».

Qué observar en las métricas (`curl localhost:3007/metricas`):

```
busqueda_modo_degradado 1                      # interruptor hacia OpenSearch abierto
busqueda_degradada_total{nivel="cache"} …
busqueda_degradada_total{nivel="basico"} …
busqueda_degradada_total{nivel="sin_respaldo"} …
```

Y en `curl localhost:3000/metricas` (svc-catalogo): `catalogo_busqueda_basica_total{resultado="ok|saturada|error"}`.

---

## 4. Mapa del código

| Pieza | Archivo |
| --- | --- |
| Cascada (caso de uso) | `servicios/svc-busqueda/src/dominio/casos-uso.ts` (`Buscador.buscar` / `degradar`) |
| Puertos `CacheResultados` y `BusquedaRespaldo` | `servicios/svc-busqueda/src/dominio/puertos.ts` |
| Campo `modo`, `copiaDe`, `reintentarEn`, `sugerenciaCorreccion` | `servicios/svc-busqueda/src/dominio/busqueda.ts` |
| Nivel 2 (Redis y memoria) | `servicios/svc-busqueda/src/adaptadores/salida/cache/cache-resultados.ts` |
| Nivel 3 (cliente con interruptor) | `servicios/svc-busqueda/src/adaptadores/salida/rest/cliente-busqueda-basica.ts` |
| Consulta tolerante, analizadores, «¿Quisiste decir…?» | `servicios/svc-busqueda/src/adaptadores/salida/opensearch/indice-opensearch.ts` |
| Búsqueda tolerante en memoria (demo) | `servicios/svc-busqueda/src/adaptadores/salida/memoria/indice-memoria.ts` |
| Endpoint `GET /v1/interno/busqueda-basica` | `servicios/svc-catalogo/src/api/rutas.ts` |
| Validación y bulkhead | `servicios/svc-catalogo/src/dominio/busqueda-basica.ts`, `casos-uso/busqueda-basica.ts` |
| Consulta SQL | `servicios/svc-catalogo/src/adaptadores/salida/postgres/almacen-pg.ts` (`buscarTexto`) |
| Migración (`unaccent`, `pg_trgm`, índice) | `servicios/svc-catalogo/migraciones/004_busqueda_basica.sql` |
| Avisos en la web | `frontend/web-qhatu/src/componentes/aviso-busqueda.tsx`, `paginas/paginas.tsx` |
| Contrato | `contratos/apis/busqueda.v1.yaml` |
| Configuración (`REDIS_URL` para svc-busqueda) | `docker-compose.yml`, `infra/terraform/modulos/plataforma/servicios.tf` |

## 5. Limitaciones conocidas

- **Productos similares** (ficha) y **sugerencias** no usan la cascada. Si OpenSearch cae, los similares responden `503` y la ficha los oculta, y el autocompletado devuelve una lista vacía. La caja de búsqueda sigue funcionando.
- La copia en caché puede mostrar un precio o stock de hasta 30 min atrás. Es aceptable porque el checkout siempre usa el valor vigente.
- La búsqueda básica usa la misma instancia de PostgreSQL que el resto del catálogo. En producción convendría dirigirla a una **réplica de lectura**: el bulkhead y el `statement_timeout` acotan el impacto, pero no lo eliminan.
- En modo `hibrido`, el embedding del texto se calcula antes de saber que OpenSearch está caído, lo que suma hasta 2 s antes de pasar a la cascada.
