# Despliegue local con Docker Compose

Guía para levantar **todo Qhatu en una sola máquina, sin cuentas de nube**, y para demostrar el flujo principal, cada patrón aplicado y los escenarios de calidad que sí se pueden probar en local.

La arquitectura documentada (secciones 10.2 y 10.4 de la documentación) se despliega en AWS. Esta guía describe **lo que se presenta**: una versión simplificada que corre en contenedores Docker locales. Cada servicio administrado de AWS se reemplaza por un sustituto local detrás del **mismo puerto** (interfaz) del código, así que la opción nube no cambia: se elige con variables de entorno ([docs/despliegue](docs/despliegue/README.md)).

> **Limitación general.** En local todo corre en una máquina: no hay latencia de red real entre servicios, ni Multi-AZ, ni balanceador, ni autoescalado, ni Cognito. Los tiempos que se midan aquí sirven para ver **tendencias** (por ejemplo, acierto de caché más rápido que la base) y para mostrar que el código registra la duración. **No validan los umbrales** de los escenarios de rendimiento, despliegue o disponibilidad, que se definen para producción. Ver [Qué se puede medir en local](#qué-se-puede-medir-en-local-y-qué-no).

## 1. Requisitos previos

| Herramienta | Versión | Para qué |
|---|---|---|
| Docker Desktop (o Docker Engine) con Compose v2 | Docker 24+, Compose 2.20+ | Todo el entorno. Asignar **al menos 6 GB de RAM** a Docker (OpenSearch usa 512 MB de heap, más 14 contenedores Node). |
| Node.js | 22 (`nvm use` lee `.nvmrc`) | Solo para los scripts de demo y medición, y para `npm run dev`. No hace falta para levantar el stack. |
| curl | cualquiera | Comandos de esta guía (en Windows, Git Bash o WSL). |

Puertos libres en el host: 3000-3010, 5432, 5672, 6379, 8080, 8081, 9200, 15672 (y 3001, 9090, 9093 con el perfil `observabilidad`). Si 5432 o 6379 están ocupados, cambie `POSTGRES_PUERTO` o `REDIS_PUERTO` en `.env`.

## 2. Arranque

```bash
cp .env.example .env            # opcional: interruptores de las demos (por defecto, todo normal)
docker compose up -d --build    # la primera vez construye 13 imágenes (5 a 10 min)
docker compose ps               # todos "healthy" o "running"; preparar-* terminan con "Exited (0)"
```

Orden de arranque (lo resuelve Compose con `depends_on` y healthchecks): PostgreSQL, Redis, RabbitMQ y OpenSearch → `preparar-volumenes` y `preparar-notificaciones` (tareas de una sola ejecución) → servicios (cada uno aplica sus migraciones y semillas al iniciar) → `web-qhatu` y `backoffice`.

Otros modos:

```bash
docker compose up -d postgres redis rabbitmq opensearch   # solo infraestructura, para correr un servicio con npm run dev
docker compose --profile observabilidad up -d             # + Prometheus (9090), Alertmanager (9093) y Grafana (3001, admin/admin)
docker compose --profile importador run --rm logistica-importador   # importador de couriers (una ejecución)
docker compose down             # detener (conserva los datos)
docker compose down -v          # detener y borrar los volúmenes (base limpia con las semillas al volver a subir)
```

`docker compose --profile app up -d --build` (comando de entregas anteriores) sigue funcionando: los servicios ya no necesitan el perfil.

## 3. Sustitutos locales de los servicios de AWS

| En AWS (arquitectura) | En local (lo que se presenta) | Cómo se elige | Qué se pierde en local |
|---|---|---|---|
| Amazon RDS PostgreSQL (una base lógica por módulo, `svc-pagos` con instancia propia) | Contenedor `postgres:16` con las bases `pedidos`, `vendedores`, `catalogo`, `logistica` y `pagos` (`infra/local/postgres/crear-bases.sql`) | `DATABASE_URL` | Multi-AZ, réplicas de lectura, failover, backups (RTO/RPO) |
| Amazon ElastiCache for Redis | Contenedor `redis:7` | `REDIS_URL` | Clúster con réplica y latencia de red real |
| Amazon MQ (RabbitMQ) | Contenedor `rabbitmq:3-management` | `RABBITMQ_URL` | Broker en clúster |
| Amazon OpenSearch Service | Contenedor `opensearch:2` de un nodo, sin seguridad | `OPENSEARCH_URL` | Réplicas del índice y tamaño real (100,000 productos) |
| Amazon API Gateway (HTTP API) + Cognito (JWT) | nginx de `web-qhatu` (8080) y `backoffice` (8081) en `infra/local/nginx/`: redirige cada `/v1/*` a su servicio y agrega `X-Rol`; el usuario va en `X-Usuario-Id` | Configuración de nginx / `vite.config.ts` | Validación del JWT, throttling del gateway |
| API Gateway WebSocket API | Servidor `ws` dentro de `svc-tiempo-real` (`ws://localhost:3010/?usuarioId=<uuid>`) | `CANAL_TIEMPO_REAL=local` (AWS: `apigateway` + `APIGW_ENDPOINT_CONEXIONES`) | Conexiones distribuidas en varias tareas; identidad por JWT |
| Amazon S3 (cargas masivas del catálogo) | Volumen `cargas-catalogo` compartido entre `svc-catalogo` y `svc-catalogo-worker` | `CARGAS_DIRECTORIO` | URLs prefirmadas |
| S3 + SFTP de couriers (importador) | Carpeta `infra/local/archivos-couriers/<courierId>/` | `IMPORTADOR_DIRECTORIO` | Descarga SFTP |
| Amazon SES / WhatsApp Business | Proveedores simulados del ambassador (latencia y % de fallas configurables) | `CORREO_MODO`, `WHATSAPP_MODO` | Envío real. LocalStack Community no implementa SES v2, así que el adaptador `CorreoSes` no se puede ejercitar sin AWS |
| Pasarela (Mercado Pago) | Pasarela simulada de `svc-pagos` que envía el webhook firmado | `PASARELA_ADAPTADOR=simulada`, `PASARELA_SIMULADA_RESULTADO` | Latencia y fallas reales de la pasarela |
| APIs de couriers, RENIEC/SUNAT | Adaptadores simulados con % de fallas | `COURIERS_PORCENTAJE_FALLAS`, `PROVEEDOR_IDENTIDAD_FALLAS` | — |
| Amazon Bedrock (Claude y Titan Embeddings) | Modelo y embeddings simulados deterministas | `MODELO_LENGUAJE=simulado`, `GENERADOR_EMBEDDINGS=simulado` | Calidad real de las respuestas y de la búsqueda semántica |
| AWS Secrets Manager | Variables de entorno de desarrollo en `docker-compose.yml` | — | Rotación y control de acceso a secretos |
| ECS Fargate + ALB (2 o más tareas por servicio) | 1 contenedor por servicio, misma postura de seguridad (solo lectura, `cap_drop: ALL`) | — | Réplicas, balanceo, autoescalado, blue/green de CodeDeploy |
| Amazon CloudWatch | Prometheus + Alertmanager + Grafana (perfil `observabilidad`) | — | Retención y alarmas gestionadas |
| CloudFront + S3 (estáticos) | nginx sirve el build de Vite | — | CDN |

## 4. Puertos y URLs

| Componente | URL en el host | Salud |
|---|---|---|
| Web Qhatu (compradores y vendedores) | http://localhost:8080 | la página carga |
| Back-office (analista de disputas) | http://localhost:8081 | la página carga |
| `svc-catalogo` | http://localhost:3000 | `/salud`, `/salud/lista`, `/metricas` |
| `svc-pedidos` | http://127.0.0.1:3002 | `/salud`, `/metricas` |
| `svc-logistica` | http://localhost:3004 | `/salud`, `/metricas` |
| `svc-pagos` | http://localhost:3005 | `/salud`, `/metricas` |
| `svc-vendedores` | http://localhost:3006 | `/salud`, `/metricas` |
| `svc-busqueda` | http://localhost:3007 | `/salud`, `/metricas` |
| `svc-asistente` | http://localhost:3008 | `/salud`, `/metricas` |
| `svc-tiempo-real` | http://localhost:3009 (HTTP) y `ws://localhost:3010` (WebSocket) | `/salud`, `/salud/lista` (Redis), `/metricas` |
| `svc-notificaciones` + `notificaciones-ambassador` | sin puerto publicado (worker; el ambassador escucha en `localhost:9100` dentro de su red) | `docker compose ps` (healthy) |
| `svc-catalogo-worker`, `catalogo-mcp` | sin puerto publicado | `docker compose ps` (healthy) |
| RabbitMQ (consola) | http://localhost:15672 (`qhatu` / `qhatu`) | colas `*.dlq` vacías |
| OpenSearch | http://localhost:9200 | `/_cluster/health` |
| PostgreSQL / Redis | `localhost:5432` (`qhatu`/`qhatu`) / `localhost:6379` | — |

Verificación rápida de salud:

```bash
for p in 3000 3002 3004 3005 3006 3007 3008 3009; do echo -n "$p "; curl -s localhost:$p/salud; echo; done
curl -s -o /dev/null -w "web %{http_code}\n" localhost:8080/
curl -s -o /dev/null -w "backoffice %{http_code}\n" localhost:8081/
docker compose ps --format 'table {{.Service}}\t{{.Status}}'
```

Logs de un servicio (JSON en una línea): `docker compose logs -f svc-pedidos`.

## 5. Datos de demostración

Las migraciones de cada servicio cargan semillas al arrancar (`servicios/svc-catalogo/migraciones/002_datos_demo.sql`, tarifas y couriers en `svc-logistica`, comisión `general` en `svc-pagos`).

| Dato | Valor |
|---|---|
| Comprador demo (Web Qhatu) | `99999999-9999-4999-8999-999999999999` |
| Vendedor demo (dueño de los productos) | `44444444-4444-4444-8444-444444444444` |
| Analista de disputas (back-office) | `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa` (`X-Rol: analista`) |
| Producto disponible | `11111111-1111-4111-8111-111111111111` «Chompa de alpaca», S/ 59.90, stock 12 |

Cada `compra-en-vivo.mjs` descuenta 1 de la chompa: tras unas 12 compras el checkout responde `409 Stock insuficiente`. Para reponer: `docker compose exec -T postgres psql -U qhatu -d catalogo -c "update producto set stock=50, version=version+1, actualizado_en=now() where id='11111111-1111-4111-8111-111111111111'"`.

| Producto agotado | `22222222-2222-4222-8222-222222222222` «Cerámica de Chulucanas» (stock 0) |
| Producto inactivo | `33333333-3333-4333-8333-333333333333` «Café de Villa Rica» |
| Couriers | `courier-rapido` y `courier-andino` (modo `API`), `courier-provincia` (modo `ARCHIVO`) |

En la Web Qhatu el usuario se cambia con `localStorage.setItem('qhatu.usuario', '<uuid>')` y el vendedor del panel en vivo con `qhatu.vendedor`.

**Catálogo ampliado (opcional, recomendado para la exposición).** Con el stack arriba, `node infra/local/demo/sembrar-demo.mjs` registra por la API de `svc-vendedores` al vendedor demo («Mercado Andino») y a 4 tiendas más (Tejidos Puno, Plata de Catacaos, Café de Altura, Andes Outdoor), espera a que queden `VERIFICADO`, crea 4 categorías (Joyería, Hogar y decoración, Deportes y aventura y Bebidas, hija de Alimentos) y publica 23 productos por la API de `svc-catalogo`; al final reconstruye el índice de búsqueda para incluir también las semillas SQL. Nada se inserta por SQL: todo pasa por cifrado del documento, índice ciego, verificación, moderación, sanitización y outbox. Es idempotente (se puede repetir sin duplicar) y hay que volver a ejecutarlo tras `docker compose down -v`. Si los vendedores quedan `PENDIENTE`, `PROVEEDOR_IDENTIDAD_FALLAS` debe ser `0`.

## 6. Flujo principal (compra protegida)

**Por la interfaz:** abrir http://localhost:8080 → buscar «chompa» → ficha → agregar al carrito → checkout (distrito Miraflores). En otra pestaña, el panel «Subpedidos nuevos» del vendedor recibe el aviso en vivo.

**Por script (recomendado para la demo, imprime tiempos):**

```bash
node infra/local/demo/compra-en-vivo.mjs
```

Salida esperada (los ms varían):

```text
WS vendedor <- Conectado
PUT /v1/carrito/items -> 204
POST /v1/pedidos -> 201 (62 ms)
WS vendedor <- PagoConfirmado (+859 ms desde el checkout)
WS vendedor <- SubpedidoCreado (+1181 ms desde el checkout)
Pedido f868…806 -> pagado
```

Qué pasa por dentro (saga coreografiada sobre `qhatu.eventos`): `svc-pedidos` valida precio y stock en `svc-catalogo` (sin caché), cotiza en `svc-logistica` y pide el cobro a `svc-pagos` → la pasarela simulada envía el webhook firmado → `PagoConfirmado` → Pedidos pasa a `pagado` y publica `SubpedidoCreado`; Catálogo descuenta stock e invalida la ficha en caché; Búsqueda reindexa; Logística crea el envío con guía; Notificaciones envía WhatsApp y correo por el ambassador; Tiempo real avisa al vendedor. Para observarlo: `docker compose logs -f svc-pedidos svc-pagos svc-tiempo-real svc-notificaciones` y la consola de RabbitMQ.

## 7. Demostración por patrón y escenario

Cada bloque indica qué se demuestra, cómo, qué observar y qué **no** se puede concluir en local.

### 7.1 Cache-Aside — `svc-catalogo` (ESC-CAT-03, ESC-CAT-01, ESC-PED-05, ESC-CAT-07)

Ficha `cat:producto:{id}` (TTL 60 s) y árbol `cat:categorias` (TTL 600 s) en Redis; se invalidan al editar, al cambiar stock por eventos y al suspender un vendedor. Precio y stock del checkout **nunca** pasan por la caché. Código: `servicios/svc-catalogo/src/dominio/casos-uso/consultas.ts` (lectura), `productos.ts` y `eventos-entrantes.ts` (invalidación), `src/adaptadores/salida/redis/cache-redis.ts` (timeout 50 ms, nunca lanza).

```bash
P=11111111-1111-4111-8111-111111111111
docker compose exec redis redis-cli DEL cat:producto:$P
curl -s -o /dev/null -w "1ª (fallo -> PostgreSQL): %{time_total}s\n" localhost:3000/v1/productos/$P
curl -s -o /dev/null -w "2ª (acierto -> Redis):    %{time_total}s\n" localhost:3000/v1/productos/$P
docker compose exec redis redis-cli TTL cat:producto:$P          # ~60
curl -s localhost:3000/metricas | grep cache_operaciones_total   # fallo / acierto / guardar
npm run medir-cache -w @qhatu/svc-catalogo                       # N=100 fallos vs aciertos: p50, p95, promedio
```

- **Invalidación:** comprar la chompa (sección 6) y volver a pedir la ficha: `stock` y `version` cambian (el evento `PagoConfirmado` borró la clave).
- **Degradación:** `docker compose stop redis` → la ficha sigue respondiendo 200 desde PostgreSQL y el log dice «Caché no disponible; se lee de la base». `docker compose start redis` para volver.
- **Comparación con y sin caché:** `CATALOGO_REDIS_URL= docker compose up -d svc-catalogo` desactiva la caché; `npm run medir-cache` vuelve a medir. Restaurar con `docker compose up -d svc-catalogo`.
- **Limitación:** en local los tiempos salen muy juntos (una medición de referencia dio p50 2.9 ms en fallo vs 1.7 ms en acierto). Muestra la tendencia y que el código mide (evidencia relativa); no valida ningún umbral de rendimiento de producción.

Cache-aside análogo en `svc-vendedores` (perfil público `vendedor:perfil:{id}`, TTL 30 s): `curl localhost:3006/v1/vendedores/<id>` dos veces y `redis-cli TTL vendedor:perfil:<id>`.

### 7.2 Avisos en vivo por WebSocket — `svc-tiempo-real`

Consumidor de `SubpedidoCreado`, `PagoConfirmado`, `DisputaAbierta` y `DisputaResuelta` (cola `tiempo-real.eventos`) que reenvía cada aviso solo a las conexiones del destinatario. Registro de conexiones en Redis (`ws:usuario:{id}`, `ws:conexion:{connectionId}`, 2 h). Código: `src/dominio/avisos.ts`, `src/adaptadores/salida/canal/canal-local.ts` (local) y `canal-apigateway.ts` (AWS), `frontend/web-qhatu/src/hooks/useTiempoReal.ts` (reconexión con espera exponencial de hasta 30 s y recarga por REST al reconectar).

```bash
node infra/local/demo/compra-en-vivo.mjs                     # muestra los avisos y su tiempo desde el checkout
docker compose exec redis redis-cli --scan --pattern 'ws:*'  # conexiones registradas
curl -s localhost:3009/metricas | grep tiempo_real_          # avisos enviados y conexiones
```

- **Reconexión:** con la Web Qhatu abierta en el panel del vendedor, `docker compose restart svc-tiempo-real`: el estado pasa a «reconectando» y vuelve solo; al reconectar recarga los subpedidos por REST (un aviso perdido no deja la pantalla desactualizada).
- **Limitación:** en local el canal es un solo proceso con los sockets en memoria y sin JWT (se confía en `?usuarioId=`). La difusión entre varias tareas, el límite de conexiones y la latencia de la API Gateway WebSocket solo se prueban en AWS.

### 7.3 Ambassador — `svc-notificaciones` + `notificaciones-ambassador` (ESC-PED-02)

El sidecar comparte la red del worker y aplica idempotencia, interruptor de circuito, límite de tasa, reintentos y timeout a cada proveedor.

```bash
AMBASSADOR_PORCENTAJE_FALLAS=100 docker compose up -d notificaciones-ambassador
docker compose exec -T svc-notificaciones node -e "
(async()=>{for(let i=0;i<7;i++){const r=await fetch('http://localhost:9100/v1/mensajes',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({canal:'correo',destinatario:['demo','example.com'].join('@'),plantilla:'pago_confirmado',datos:{},idempotencyKey:'demo-'+Date.now()+i})});console.log(i,r.status,await r.text())}
console.log(await (await fetch('http://localhost:9100/salud')).text())})()"
AMBASSADOR_PORCENTAJE_FALLAS=0 docker compose up -d notificaciones-ambassador
```

Observar: las primeras respuestas son `502` (proveedor caído tras reintentos), luego `503 circuito_abierto` y `/salud` muestra `"correo":"abierto"`. Con una compra durante la falla, `notificaciones.envio` queda pendiente y se reenvía al restablecer (0 notificaciones perdidas): `docker compose exec postgres psql -U qhatu -d pedidos -c "select tipo,canal,estado from notificaciones.envio order by id desc limit 6"`.

### 7.4 Choreography — disputas (`svc-vendedores`, `svc-pagos`, `svc-pedidos`)

Sin orquestador: `EntregaConfirmada` habilita la disputa, abrirla publica `DisputaAbierta` (Pagos suspende la liberación) y resolverla publica `DisputaResuelta`.

1. Entregar un subpedido (por el importador, ver 7.6) para que exista `EntregaConfirmada`.
2. Abrir la disputa como comprador:
   ```bash
   curl -s -X POST localhost:3006/v1/disputas -H 'content-type: application/json' \
     -H 'X-Usuario-Id: 99999999-9999-4999-8999-999999999999' \
     -d '{"subpedidoId":"<subpedidoId>","motivo":"Producto distinto al publicado"}'
   ```
3. Resolver en el back-office (http://localhost:8081, «a favor del comprador») o con `POST /v1/disputas/<id>/resolucion` y cabeceras `X-Rol: analista`.
4. Observar: el vendedor y el comprador reciben `DisputaAbierta`/`DisputaResuelta` por WebSocket; Pedidos pasa el subpedido a `en_disputa` y luego a `reembolsado`; Notificaciones envía los avisos.

### 7.5 Módulo 5(Sevillano) — Pagos (`svc-pagos`, `pagos-procesos`): ESC-PAG-01, ESC-PAG-06, ESC-PAG-10 (+ Compensating Transaction) y ESC-PAG-04

Escenarios del módulo que se presentan en local. El resto (ESC-PAG-02, 03, 05, 07, 08, 09, 11, 12, 13) se declara como mejora o como no medible en local. Secreto del webhook en local: `solo-desarrollo-webhook` (en AWS viene de Secrets Manager). `svc-pagos` está en el scrape de Prometheus (`job="servicios-qhatu"`, target `svc-pagos:3000`, perfil `observabilidad`).

Variables para un cobro directo a Pagos (sin pasar por Pedidos):

```bash
P=$(node -e "console.log(crypto.randomUUID())"); S=$(node -e "console.log(crypto.randomUUID())")
V=44444444-4444-4444-8444-444444444444; PR=11111111-1111-4111-8111-111111111111
COBRO='{"pedidoId":"'$P'","monto":"59.90","moneda":"PEN","subpedidos":[{"subpedidoId":"'$S'","vendedorId":"'$V'","monto":"59.90","items":[{"productoId":"'$PR'","cantidad":1}]}]}'
```

#### ESC-PAG-01 (disponibilidad): la pasarela no responde al cargo

Táctica (ADR-TAC-PAG-01): tiempo de espera de 10 s al cargo, «sin respuesta» = resultado desconocido (`pendiente`), y reintento **solo de la consulta de estado** cada 30 s; nunca se repite el cargo. A los 5 min sin estado final: revisión manual (log de error + métrica). `POST /v1/cobros` responde como máximo en 3 s (`COBRO_TIEMPO_RESPUESTA_MS`), por debajo de los 5 s de `svc-pedidos`. Código: `servicios/svc-pagos/src/dominio/casos-uso/cobros.ts` (`IniciarCobro`, `ConfirmarPago.resolver`, `VerificarCobrosPendientes`). Prueba: `test/unit/cobros.test.ts` («ESC-PAG-01: la pasarela no responde al cargo»).

```bash
PASARELA_SIMULADA_RETRASO_COBRO_MS=15000 docker compose up -d svc-pagos   # la pasarela cobra pero responde a los 15 s
curl -s -w "  (%{time_total}s)\n" -X POST localhost:3005/v1/cobros -H 'content-type: application/json' \
  -H "Idempotency-Key: $P" -d "$COBRO"                 # 201 {"estado":"pendiente"} en ~3 s, sin urlPago
docker compose logs -f svc-pagos | grep -E "no respondió|resuelto por consulta|cargo creado"
# ~10 s: "La pasarela no respondió al cargo: el cobro queda pendiente y se consultará"
# 30-60 s: "Cobro pendiente resuelto por consulta de estado (sin repetir el cargo)" estado=confirmado
curl -s localhost:3005/v1/cobros/<cobroId>             # "estado":"confirmado"
curl -s localhost:3005/metricas | grep pagos_cobros_verificacion_total   # sin_respuesta 1, resuelto_confirmado 1
```

- **0 cobros duplicados:** en el log, «Pasarela simulada: cargo creado» aparece **una sola vez** por cobro (`cargosCreados`), aunque el verificador consulte varias veces. Repetir el `POST` con la misma `Idempotency-Key` devuelve `200` y el mismo `cobroId`.
- **Por el flujo completo:** con el retraso activo, `node infra/local/demo/compra-en-vivo.mjs` deja el pedido pendiente de pago (Pedidos recibe `201` a tiempo, sin cortar a los 5 s) y pasa a `pagado` cuando el verificador confirma.
- **Revisión manual (tope de 5 min, acortado para la demo):** `PASARELA_SIMULADA_RESULTADO=pendiente COBRO_TIEMPO_MAXIMO_VERIFICACION_MS=60000 docker compose up -d svc-pagos`, crear un cobro con otro `P`, y al minuto el log `error` «Cobro sin estado final tras el tiempo máximo: revisión manual» y `select id, revision_manual_desde from cobros where revision_manual_desde is not null` en la base `pagos`.
- **Con pantallas (demo para la presentación):** con el retraso de 15 s activo, comprar en la Web Qhatu (`http://localhost:8080`, comprador demo) y pagar. El carrito muestra «Procesando tu pago» → «Pago en verificación» (a los 10 s, con el aviso «No vuelvas a pagar ni cierres esta página» y el botón de pago bloqueado) → «Pago confirmado» (30-60 s). La pantalla consulta `GET /v1/pagos/pedidos/<pedidoId>/estado` cada 3 s (solo el dueño del pedido; otro comprador recibe `404`). En el back-office (`http://localhost:8081/#cobros`, pestaña «Cobros») se ve por cobro: **cargos enviados a la pasarela (1 ✓)**, consultas de estado, cuándo la pasarela dejó de responder y el tiempo hasta el resultado; la tarjeta «Cobros con cargo duplicado» debe quedar en **0**. Fuente: `GET /v1/operaciones/cobros` (cabecera `X-Rol: operaciones`), columnas `cargos_enviados`, `consultas_estado` y `sin_respuesta_en` de la migración `003_evidencia_cobros_webhooks.sql`. Prueba: `test/integracion/pantallas.test.ts`.
- Restaurar: `docker compose up -d svc-pagos` (sin las variables).
- Efecto secundario del cobro directo: su `PagoConfirmado` llega a `svc-pedidos` con un `pedidoId` que no existe y, tras 5 intentos, queda en `pedidos.pago.dlq`. Es esperado (no hay pedido); para dejar las DLQ vacías: `curl -s -u qhatu:qhatu -X DELETE localhost:15672/api/queues/%2F/pedidos.pago.dlq/contents`.
- **Medición válida en local:** cantidad de cargos (1) y estado final; el tiempo hasta resolverse (30-60 s, depende del intervalo de 30 s) es funcional. El «99% en 5 min» no se mide en local.

#### ESC-PAG-06 (seguridad): webhook falso o reenviado

Táctica (ADR-TAC-PAG-06): firma `x-signature: ts=<s>,v1=<HMAC-SHA256 de id:<referencia>;request-id:<x-request-id>;ts:<ts>;>` (esquema de Mercado Pago) verificada en tiempo constante por el adaptador de la pasarela (`verificarWebhook` del puerto), rechazo si la marca de tiempo se aleja más de 5 min, y el estado se confirma **consultando a la pasarela**, no por lo que diga el webhook. Código: `src/adaptadores/salida/pasarela/x-signature.ts`, `pasarela-simulada.ts`, `src/api/webhooks.ts`. Pruebas: `test/unit/webhook-firma.test.ts`, `test/integracion/api.test.ts` («webhook»).

```bash
curl -s -X POST localhost:3005/v1/webhooks/pasarela -H 'content-type: application/json' -d '{"referencia":"sim-x"}'
#   401 {"error":"Firma inválida","motivo":"firma_invalida"}  (sin firma)
export PASARELA_SECRETO_WEBHOOK=solo-desarrollo-webhook
npm run simular-webhook -w @qhatu/svc-pagos -- sim-$P --alterar          # 401 firma_invalida (webhook falso)
npm run simular-webhook -w @qhatu/svc-pagos -- sim-$P --antiguedad=600   # 401 fuera_de_ventana (reenvío viejo)
npm run simular-webhook -w @qhatu/svc-pagos -- sim-$P                    # 200 {"estado":"confirmado"} (o el estado actual); requiere el cobro de ESC-PAG-01 con ese $P, si no: 404
curl -s localhost:3005/metricas | grep pagos_webhooks_rechazados_total     # por motivo
```

Observar también el log `warn` «Webhook de la pasarela con firma inválida» con su `motivo`, y que ningún `401` deja eventos en `outbox` (`select tipo from outbox order by id desc limit 3`). **Medición válida en local:** 100% de webhooks sin firma válida rechazados. La alarma en CloudWatch es de la propuesta AWS; en local se ve la métrica en Prometheus (no hay regla de alerta de pagos en `alertas.yml`).

**Con pantallas (demo para la presentación):** en el back-office, pestaña «Seguridad de webhooks» (`http://localhost:8081/#webhooks`), elegir un cobro objetivo (por defecto el pendiente más reciente; lo ideal es uno «en verificación» de la demo de ESC-PAG-01) y pulsar los tres ataques: «Webhook sin firma», «Firma inventada» y «Reenvío de hace 10 min». Cada intento muestra `401 ✓ rechazado`, su motivo y el estado del cobro antes → después «(sin cambios ✓)». Abajo, el registro de intentos rechazados (tabla `webhooks_rechazados`: motivo, referencia declarada, IP de origen, hora) y los totales por motivo. Fuente: `GET /v1/operaciones/webhooks-rechazados`. Prueba: `test/integracion/pantallas.test.ts` (tres webhooks falsos → `401`, registrados, sin `PagoConfirmado`; un cuerpo mal formado → `400` y no se cuenta).

#### ESC-PAG-10 (interoperabilidad) y Compensating Transaction

`EntregaConfirmada` duplicado sin efecto: el consumidor inserta el `eventId` en `evento_procesado` en la misma transacción del cambio (`src/dominio/casos-uso/custodia.ts`, `unaVez`), ack después del commit, 5 intentos y DLQ `pagos.eventos.dlq`. Prueba: `test/unit/custodia-compensaciones.test.ts` («EntregaConfirmada inicia el periodo de reclamo una sola vez aunque llegue duplicado»).

```bash
# tras entregar un subpedido (7.6): el reclamo se inició una sola vez
docker compose exec postgres psql -U qhatu -d pagos -c "select subpedido_id, estado, reclamo_hasta from retenciones order by actualizado_en desc limit 3"
docker compose exec postgres psql -U qhatu -d pagos -c "select tipo, count(*) from evento_procesado group by tipo"
# reenviar el mismo mensaje desde la consola de RabbitMQ (Publish a pagos.eventos con el mismo eventId): sin cambios
```

Compensating Transaction (8.5): cancelar un pedido pagado.

```bash
curl -s -X POST localhost:8080/v1/pedidos/<pedidoId>/cancelacion -H 'content-type: application/json' \
  -H 'X-Usuario-Id: 99999999-9999-4999-8999-999999999999' -d '{"motivo":"demo"}'
curl -s "localhost:3005/v1/compensaciones?estado=EJECUTADA"      # reembolso:<subpedidoId>, EJECUTADA
docker compose exec postgres psql -U qhatu -d pagos -c "select idempotency_key, estado, intentos from compensaciones"
```

Observar: `PedidoCancelado` → compensación `EJECUTADA` con la clave `reembolso:<subpedidoId>` → `ReembolsoEmitido` → pedido `reembolsado`. Un `PedidoCancelado` repetido no crea otra compensación. `PASARELA_SIMULADA_RESULTADO=rechazado docker compose up -d svc-pagos` muestra la rama `PagoRechazado`. **Medición válida en local:** efecto único (1 fila por evento); el «≤ 1 min» es una cota optimista en local.

#### ESC-PAG-04 (rendimiento): liquidación por lotes (`pagos-procesos`)

En AWS cada proceso es una tarea ECS lanzada por EventBridge Scheduler. En local no hay scheduler: se ejecutan **a mano** con la misma imagen de `svc-pagos` (no levanta HTTP, corre una vez y termina):

```bash
docker compose run --rm --no-deps svc-pagos node dist/procesos/liberacion.js
docker compose run --rm --no-deps svc-pagos node dist/procesos/liquidacion.js
docker compose run --rm --no-deps svc-pagos node dist/procesos/conciliacion.js   # con la pasarela simulada marca todo FALTA_EN_PASARELA (el reporte vive en memoria)
docker compose run --rm --no-deps svc-pagos node dist/procesos/facturacion.js
```

Demo de la liquidación con 5,000 vendedores (datos sintéticos, solo para la demo):

```bash
docker compose exec -T postgres psql -U qhatu -d pagos -c "DO \$\$ DECLARE a uuid; BEGIN FOR i IN 1..5000 LOOP a := gen_random_uuid();
  INSERT INTO asientos (id, tipo, referencia) VALUES (a, 'DEMO_SALDO', 'demo-esc-pag-04');
  INSERT INTO movimientos (asiento_id, cuenta, monto_centimos) VALUES (a, 'vendedor:' || gen_random_uuid(), 1000), (a, 'custodia', -1000);
  END LOOP; END \$\$;"
docker compose run --rm --no-deps svc-pagos node dist/procesos/liquidacion.js
# log "Proceso liquidacion terminado" con resultado.vendedores = 5000 y duracionMs
docker compose exec postgres psql -U qhatu -d pagos -c "select estado, vendedores, total_centimos from liquidaciones order by creado_en desc limit 1"
```

Táctica (ADR-TAC-PAG-04): lotes de 500 vendedores, cada lote en su propia transacción (`LiquidarVendedores` en `src/dominio/casos-uso/procesos.ts`), en un proceso separado del checkout. Prueba: `test/unit/procesos.test.ts` («LiquidarVendedores»). **Medición:** `duracionMs` es local y solo referencial (sin RDS ni Fargate); no valida «≤ 30 min» ni «checkout +10% como máximo». Mientras corre, `curl localhost:3005/salud` sigue respondiendo (proceso aparte).

### 7.6 Logística — `svc-logistica` / `logistica-importador` (módulo 4, SANTIN)

Se presentan 5 escenarios (ESC-LOG-01, 05, 07, 08 y ESC-STRANGLER-01). Antes: `docker compose up -d --build svc-logistica` (toma los cambios del módulo). Variables útiles:

```bash
COORD='-H X-Usuario-Id:cccccccc-cccc-4ccc-8ccc-cccccccccccc -H X-Rol:coordinador'
ULTIMO="docker compose exec -T postgres psql -U qhatu -d logistica -At -c"
# subpedido del último envío creado:
$ULTIMO "select subpedido_id, courier_id, guia, estado from envio order by estado_actualizado_en desc limit 1"
```

**A. ESC-LOG-07 + Pipe-and-Filter (interoperabilidad, courier por archivo).** Con la semilla, `courier-provincia` (modo `ARCHIVO`) es el más barato: cada compra genera una guía `ARC-…`.

```bash
node infra/local/demo/compra-en-vivo.mjs
$ULTIMO "select guia from envio where courier_id='courier-provincia' and estado='GUIA_GENERADA' limit 1"
# con esa guía (p. ej. ARC-4AB4C29A):
printf 'guia,estado,fecha,evidencia_tipo,evidencia_ref\nARC-4AB4C29A,20,2026-12-03T10:00:00Z,,\nARC-4AB4C29A,40,2026-12-03T12:00:00Z,firma,firma-demo-001\nARC-4AB4C29A,99,2026-12-03T12:00:00Z,,\n' \
  > infra/local/archivos-couriers/courier-provincia/entrega.csv
docker compose --profile importador run --rm logistica-importador
```

Observar: el reporte «Importación de estados terminada» (2 filas aplicadas y 1 rechazada con el motivo «Estado sin equivalencia: 99»), el archivo en `procesados/`, el envío en `ENTREGADO` con el estado original `40` en `estado_envio`, y `EntregaConfirmada` en los logs de Pagos y Vendedores.

**B. ESC-STRANGLER-01 (mantenibilidad): migrar `courier-provincia` a API sin desplegar, y revertir.**

```bash
curl -s -X PATCH localhost:3004/v1/couriers/courier-provincia $COORD -H 'content-type: application/json' -d '{"modoIntegracion":"API"}'
node infra/local/demo/compra-en-vivo.mjs          # la nueva guía ya es PRV-… (generada por la API del courier)
$ULTIMO "select subpedido_id, guia from envio order by estado_actualizado_en desc limit 1"
```

Observar: sin reiniciar ni desplegar nada, la siguiente asignación usa la API (`PRV-`), el importador ignora a `courier-provincia` y su webhook queda activo (paso C). `git diff main -- servicios/svc-pagos servicios/svc-vendedores servicios/svc-pedidos` vacío: 0 cambios en los consumidores. Al final de la demo, revertir con `{"modoIntegracion":"ARCHIVO"}`: el webhook de ese courier pasa a la DLQ con «integrado por archivo».

**C. ESC-LOG-08 (interoperabilidad): entrega confirmada por webhook firmado.** Con el subpedido del paso B:

```bash
node infra/local/demo/logistica-webhook.mjs entregar <subpedidoId>
docker compose logs --since 1m svc-logistica | grep -E "Estado de courier procesado"
docker compose logs --since 1m svc-pagos svc-vendedores | grep -i EntregaConfirmada
```

Observar: cada webhook responde `202 {"encolado":true}` sin esperar a la base (cola `logistica.estados-courier` en http://localhost:15672, ADR-LOG-02); el log «Estado de courier procesado» trae `demoraMs` (recepción → aplicado); el script imprime los ms hasta que el seguimiento muestra `ENTREGADO`; `EntregaConfirmada` llega a Pagos y Vendedores tras el ciclo del outbox (≤ 5 s). **Medición local**: es una cota optimista (sin red real); muestra que el código mide y que el orden de magnitud es de segundos frente al minuto exigido, no el cumplimiento en producción.

**D. ESC-LOG-05 (seguridad): notificaciones falsas de entrega.** Con otro subpedido en `GUIA_GENERADA` de un courier en API (repetir la compra del paso B):

```bash
node infra/local/demo/logistica-webhook.mjs ataques <subpedidoId>
docker compose logs --since 1m svc-logistica | grep "Webhook de courier rechazado"
```

Observar: sin firma, firma inventada, secreto equivocado y mensaje reenviado con marca de tiempo de hace 6 min → `401`; el envío no cambia de estado (0 `EntregaConfirmada`); cada intento queda en el log con `courier`, `ip` y `motivo`, y en la métrica `webhook_rechazos_total{courier,motivo}` (`curl -s localhost:3004/metricas | grep webhook_rechazos`). Válido en local (no depende de la infraestructura).

**E. ESC-LOG-01 (disponibilidad): un courier con API no responde.** Con `courier-provincia` en `API` (paso B), simular que solo ese courier cae:

```bash
COURIERS_FALLAS=courier-provincia=100 docker compose up -d svc-logistica
for i in 1 2 3 4 5 6; do node infra/local/demo/compra-en-vivo.mjs > /dev/null; done
$ULTIMO "select courier_id, count(*) from envio where estado_actualizado_en > now() - interval '5 min' group by 1"
curl -s localhost:3004/metricas | grep courier_interruptor_abierto
docker compose logs --since 3m svc-logistica | grep -E "no generó la guía|Interruptor de circuito abierto"
docker compose up -d svc-logistica                 # restablecer (sin fallas)
```

Observar: los 6 subpedidos tienen guía de `courier-rapido` (0 sin despachar); tras 5 fallas el log «Interruptor de circuito abierto» y `courier_interruptor_abierto{courier="courier-provincia"} 1`; desde ahí las llamadas a ese courier fallan al instante sin esperar los 5 s. Los demás couriers no se ven afectados. Lo que no se prueba en local: el reintento cada 10 min durante 2 h con cola y alerta SNS (en el código es una tarea cada 60 s, `INTERVALO_REINTENTO_GUIAS_MS`).

Pruebas automatizadas de los mismos escenarios: `npm test -w @qhatu/svc-logistica` (`test/unit/dominio.test.ts`: «ESC-LOG-01: interruptor…», «ESC-LOG-07…»; `test/integracion/api.test.ts`: «ESC-LOG-05…», «Strangler Fig…»).

### 7.7 Disponibilidad: interruptores y respaldos

| Escenario | Cómo provocarlo | Qué observar |
|---|---|---|
| ESC-PED-01: Logística no responde en el checkout | `docker compose stop svc-logistica`, hacer un checkout a Miraflores | `201` con `"envio":"10.00"` (tarifa de respaldo) y log «Cotización no disponible; se usa la tarifa de respaldo». `docker compose start svc-logistica` |
| ESC-CAT-01: falla el índice de búsqueda | Paso a paso en 7.13 | Degradación en cascada: `modo: cache` (copia de la misma búsqueda) → `modo: basico` (PostgreSQL) → `503` con `Retry-After: 30` y árbol de categorías; la web muestra un aviso en cada nivel |
| ESC-LOG-01: un courier con API caído | `COURIERS_FALLAS=courier-provincia=100 docker compose up -d svc-logistica` (ver 7.6 E) | métrica `courier_interruptor_abierto` y reasignación al siguiente courier |
| Proveedor de identidad caído (ESC-VEN-01) | `PROVEEDOR_IDENTIDAD_FALLAS=100 docker compose up -d svc-vendedores` y registrar un vendedor | el registro se acepta en `PENDIENTE` y se verifica al restablecer |
| Redis caído (Cache-Aside) | `docker compose stop redis` | el catálogo lee de PostgreSQL (7.1) |

**Réplicas en local (opcional):** el profesor sugirió pilotear disponibilidad bajando réplicas. `docker compose up -d --scale svc-busqueda=3 --no-recreate` levanta 3 réplicas (quitar antes el mapeo de puerto del host de ese servicio o acceder solo por el nginx de 8080, que resuelve el nombre del servicio por DNS de Docker). Es una aproximación: no es el ALB ni Multi-AZ.

### 7.8 Seguridad

| Escenario | Comando | Esperado |
|---|---|---|
| ESC-PAG-06: webhook sin firma | `curl -s -X POST localhost:3005/v1/webhooks/pasarela -H 'content-type: application/json' -d '{}'` | `401 Firma inválida` |
| ESC-PED-06: rol incorrecto | `curl -s localhost:3002/v1/carrito -H 'X-Usuario-Id: 99999999-9999-4999-8999-999999999999'` (sin `X-Rol`) | `403 Rol no autorizado` |
| ESC-PED-05: precio cambiado | checkout con `items:[{productoId, cantidad:1, precio:"1.00"}]` | `409` (el precio se valida contra Catálogo sin caché) |
| ESC-CAT-06: HTML malicioso | publicar un producto con `<script>` en la descripción (paso a paso en 7.12) | la ficha lo devuelve sanitizado; la suite de 118 cargas pasa |
| Idempotencia del checkout | repetir `POST /v1/pedidos` con la misma `Idempotency-Key` | `200` con el mismo pedido, sin segundo cobro |

### 7.9 Carga masiva (Pipe-and-Filter) — `svc-catalogo-worker` (ESC-CAT-04, ESC-CAT-13)

```bash
V=44444444-4444-4444-8444-444444444444
curl -s -X POST localhost:3000/v1/cargas -H 'content-type: application/json' -H "X-Usuario-Id: $V" \
  -d '{"nombre":"demo.csv","contenido":"titulo,descripcion,precio,stock,categoriaId\nManta andina,Tejida en Cusco,89.90,5,55555555-5555-4555-8555-555555555556\nX,fila invalida,-1,1,55555555-5555-4555-8555-555555555556"}'
curl -s localhost:3000/v1/cargas/<cargaId> -H "X-Usuario-Id: $V"   # COMPLETADA, 1 válida, 1 rechazada con su motivo
curl -s "localhost:3007/v1/busqueda?q=manta"                         # visible en la búsqueda segundos después
```

### 7.10 Asistente (interruptor y límite por usuario)

```bash
curl -s -X POST localhost:8080/v1/asistente/consultas -H 'content-type: application/json' \
  -H 'X-Usuario-Id: 99999999-9999-4999-8999-999999999999' -d '{"mensaje":"quiero una chompa abrigadora"}'
ASISTENTE_HABILITADO=false docker compose up -d svc-asistente     # → 503 y la web oculta el panel
```

La consulta 11 del mismo usuario en un minuto responde `429` (`asi:limite:{usuarioId}` en Redis).

### 7.11 Observabilidad

`docker compose --profile observabilidad up -d` → Prometheus http://localhost:9090/targets (todos los servicios `up`), Grafana http://localhost:3001 (tablero de `svc-catalogo`). `PORCENTAJE_FALLAS=30 docker compose up -d svc-catalogo` y `npm run trafico -w @qhatu/svc-catalogo` disparan la alerta de tasa de errores en Alertmanager.

### 7.12 Módulo 2: Vendedores (GONZALES), escenarios presentados

Variables de apoyo (Git Bash):

```bash
V=$(node -e "console.log(crypto.randomUUID())")      # nuevo vendedor
A=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa                # analista
PSQL="docker compose exec -T postgres psql -U qhatu -d vendedores -c"
```

**ESC-VEN-01 (disponibilidad, reintento).** Código: `servicios/svc-vendedores/src/dominio/vendedores.ts` (`verificarPendientes`, `esperaReintento`) y la tarea periódica de `src/index.ts`. Prueba: `test/unit/dominio.test.ts` («ESC-VEN-01…»).

```bash
PROVEEDOR_IDENTIDAD_FALLAS=100 docker compose up -d svc-vendedores      # proveedor caído
curl -s -X POST localhost:3006/v1/vendedores -H 'content-type: application/json' -H "X-Usuario-Id: $V" \
  -d '{"nombre":"Tienda Demo","tipoDocumento":"DNI","numeroDocumento":"45678912"}'   # 202 PENDIENTE
$PSQL "select estado, intentos_verificacion, proximo_intento_en - now() as espera from vendedor where id='$V'"
docker compose logs --since 1m svc-vendedores | grep Verificación                     # reintentos: 1, 2…
PROVEEDOR_IDENTIDAD_FALLAS=0 docker compose up -d svc-vendedores        # se restablece
curl -s localhost:3006/v1/vendedores/yo -H "X-Usuario-Id: $V"           # VERIFICADO al vencer la espera
```

Observar: el registro se acepta (202) durante la falla; la espera crece 30 s, 1 min, 2 min… (tope 15 min). Medición válida en local: el estado y la espera de `proximo_intento_en`. Las 24 h de la medida se cubren por diseño (tope de 15 min). Simplificación: tarea periódica con `FOR UPDATE SKIP LOCKED`, no la cola RabbitMQ con TTL/DLX del ADR.

**ESC-VEN-03 (rendimiento, cache-aside del perfil).** Código: `src/dominio/vendedores.ts` (`perfil`), `src/adaptadores/salida/redis/cache-redis.ts`. Prueba: `test/unit/cache-perfil.test.ts`.

```bash
for i in 1 2 3; do curl -s -o /dev/null -w "%{time_total}s\n" localhost:3006/v1/vendedores/$V; done
docker compose exec redis redis-cli TTL vendedor:perfil:$V              # ≤ 30
curl -s localhost:3006/metricas | grep cache_operaciones_total          # 1 fallo, luego aciertos
docker compose stop redis; curl -s localhost:3006/v1/vendedores/$V; docker compose start redis   # 200 desde PostgreSQL
```

Medición: tiempos relativos fallo/acierto y el contador `cache_operaciones_total` (solo tendencia; el p95 ≤ 800 ms con 5,000 usuarios no se mide en local).

**ESC-VEN-07 (interoperabilidad, `DisputaResuelta` → Pagos).** Seguir 7.4 (entregar, abrir y resolver). Código: `src/dominio/disputas.ts` (`resolver` escribe el outbox en la misma transacción), `src/adaptadores/salida/mensajeria/publicador-outbox.ts` (cada 5 s). Pruebas: `test/unit/dominio.test.ts` («Disputas coreografiadas»), `test/unit/mensajeria.test.ts`. Medición (cota optimista local, no del umbral en nube):

```bash
$PSQL "select tipo, publicado_en - creado_en as demora from outbox where tipo like 'Disputa%' order by id desc limit 2"
docker compose exec -T postgres psql -U qhatu -d pagos -c "select tipo, procesado_en from evento_procesado where tipo like 'Disputa%' order by procesado_en desc limit 2"   # Pagos procesó DisputaAbierta y DisputaResuelta (su log no menciona «disputa»)
```

**ESC-VEN-10 (mantenibilidad, puerto `ProveedorIdentidad`).** Código: `src/dominio/puertos.ts` (puerto), `src/adaptadores/salida/terceros/` (adaptadores `simulado` y `http`, `fabrica-proveedor.ts`). Prueba de contrato común a los adaptadores: `test/unit/proveedor-identidad.test.ts`.

```bash
node servicios/svc-vendedores/scripts/proveedor-identidad-http-simulado.mjs &   # proveedor externo en :4010
PROVEEDOR_IDENTIDAD=http docker compose up -d svc-vendedores            # cambio de proveedor = configuración
# registrar otro vendedor (como en ESC-VEN-01): el script imprime "POST /verificaciones" y queda VERIFICADO
npx vitest run --root servicios/svc-vendedores test/unit/proveedor-identidad.test.ts
git show --stat <commit del adaptador http>                             # archivos tocados
```

Medición válida en local: archivos tocados fuera de `adaptadores/salida/terceros/` al agregar el adaptador http (solo `config/index.ts` y la raíz de composición `index.ts`, una única vez). Los días-persona no se miden.

**ESC-VEN-11 (seguridad, cifrado del DNI/RUC).** Código: `src/adaptadores/salida/cifrado/cifrador-aes.ts` (AES-256-GCM + índice ciego HMAC) y `verificarPendientes` (detecta la alteración). Pruebas: `test/unit/dominio.test.ts` («ESC-VEN-11…»).

```bash
$PSQL "select tipo_documento, documento_cifrado, documento_indice from vendedor limit 3"   # 0 DNI/RUC legibles
curl -s localhost:3006/v1/vendedores/yo -H "X-Usuario-Id: $V"           # ninguna vista devuelve el número
# el atacante altera el dato cifrado y el registro vuelve a verificarse:
$PSQL "update vendedor set documento_cifrado = split_part(documento_cifrado,'.',1)||'.'||split_part(documento_cifrado,'.',2)||'.AAAAAAAAAAA=', estado='PENDIENTE', proximo_intento_en=now() where id='$V'"
curl -s localhost:3006/v1/vendedores/observados -H "X-Usuario-Id: $A" -H 'X-Rol: analista'  # OBSERVADO, motivo de integridad
docker compose logs --since 1m svc-vendedores | grep alterado
```

Simplificaciones: dos claves derivadas de la clave maestra (no DEK por campo ni rotación); no existe un endpoint que descifre (no hay rol `verificador`), así que todo acceso al documento en claro se rechaza por construcción.

**Con pantallas (demo para la presentación):** en el back-office, pestaña «Seguridad de datos» (`http://localhost:8081/#datos`). El bloque «Registrar vendedor» simula a un vendedor que se registra (cada envío es un usuario nuevo): «Vendedor válido» → `202 ✓ aceptado (PENDIENTE)` y en unos 5 s la fila pasa a `VERIFICADO`; «Repetir el último documento» → `409 ✓ bloqueado` por el índice ciego, sin descifrar, y la tabla no cambia; «Titular inconsistente (termina en 9)» (ESC-VEN-05) → `202` y luego `OBSERVADO` con «El titular del DNI no coincide con la fuente oficial»; «Formato inválido» (DNI de 7 dígitos) → `400`. Los intentos muestran el número enmascarado (`DNI ****5678`). Debajo, la tabla `vendedor` tal como está guardada: `documento_cifrado` partido en `iv` · `etiqueta GCM` · `datos`, el `documento_indice` (HMAC) y el estado; la tarjeta «DNI/RUC legibles en la base» debe quedar en **0**. Para la alteración, el recuadro «Probar la alteración» trae el `UPDATE` de arriba con el id del vendedor elegido, listo para copiar y ejecutar en la terminal (la pantalla no escribe en la base): en unos 5 s la fila queda `OBSERVADO` con «⚠ Alteración detectada al descifrar (etiqueta GCM)» y la tarjeta «Alteraciones detectadas» sube a 1. Fuente: `GET /v1/auditoria/vendedores` (cabecera `X-Rol: analista`; solo lectura, no descifra). Prueba: `test/integracion/auditoria.test.ts`.

**Seguridad adicional (ESC-VEN-06, solo el bloqueo al escribir).** Una reseña o disputa sobre un `EntregaConfirmada` sin `compradorId` responde `404` (prueba en `test/unit/dominio.test.ts`). El detector horario de reseñas sospechosas no está implementado.


### 7.13 Módulo 3 (LUNA): escenarios presentados

Escenarios con la cadena completa (escenario → ADR → código → prueba → demo): ESC-CAT-03 (rendimiento con Cache-Aside, demo en [7.1](#71-cache-aside--svc-catalogo-esc-cat-03-esc-cat-01-esc-ped-05-esc-cat-07)) y los cuatro de abajo. Antes de empezar: stack arriba (sección 2) y, en otra terminal, `docker compose logs -f svc-busqueda svc-catalogo svc-tiempo-real`.

#### ESC-CAT-01 · Disponibilidad: búsqueda degradada en cascada (ADR-TAC-CAT-01 + Cache-Aside)

Diseño completo, decisiones y alternativas descartadas: [docs/busqueda/README.md](docs/busqueda/README.md). Si OpenSearch no responde, `svc-busqueda` prueba en orden: (2) la copia del mismo resultado guardada en Redis en los últimos 30 min, (3) la búsqueda básica de `svc-catalogo` sobre PostgreSQL y (4) `503` con la navegación por categorías. El campo `modo` de la respuesta dice qué nivel respondió.

Código: `servicios/svc-busqueda/src/adaptadores/salida/opensearch/indice-con-interruptor.ts` (800 ms; 50% de fallas en 10 s con al menos 20 solicitudes; prueba cada 30 s), `servicios/svc-busqueda/src/dominio/casos-uso.ts` (`Buscador`: la cascada), `servicios/svc-busqueda/src/adaptadores/salida/cache/cache-resultados.ts` (nivel 2), `servicios/svc-busqueda/src/adaptadores/salida/rest/cliente-busqueda-basica.ts` (nivel 3, con su propio interruptor), `servicios/svc-catalogo/src/api/rutas.ts` (`GET /v1/interno/busqueda-basica` con bulkhead de 4; `GET /v1/categorias` y `GET /v1/categorias/:id/productos`), `frontend/web-qhatu/src/componentes/aviso-busqueda.tsx` y `navegacion-categorias.tsx`. Pruebas: `npm test -w @qhatu/svc-busqueda` (`test/integracion/degradacion.test.ts`: los 4 niveles; `test/integracion/api.test.ts`: «ESC-CAT-01: tras 20 fallas abre el interruptor…») y `npm test -w @qhatu/svc-catalogo` (`test/integracion/api.test.ts`: búsqueda básica, bulkhead y «ESC-CAT-01: lista los productos visibles de una categoría…»).

```bash
curl -s "localhost:8080/v1/busqueda?q=chompa" | grep -o '"modo":"[a-z]*"'          # completo (y queda la copia)
docker compose stop opensearch
for i in $(seq 1 22); do curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" "localhost:8080/v1/busqueda?q=ceramica"; done
curl -s "localhost:8080/v1/busqueda?q=chompa"   | grep -oE '"(modo|copiaDe)":"[^"]*"'  # modo cache + copiaDe
curl -s "localhost:8080/v1/busqueda?q=ceramica" | grep -o '"modo":"[a-z]*"'          # modo basico (PostgreSQL)
curl -s localhost:3007/metricas | grep -E "busqueda_modo_degradado|busqueda_degradada_total"
curl -s localhost:3000/metricas | grep catalogo_busqueda_basica_total
docker compose stop svc-catalogo                                                    # nivel 4
curl -si "localhost:8080/v1/busqueda?q=vasija" | grep -iE "^HTTP|retry-after|modo"   # 503, Retry-After: 30, {"modo":"degradado"}
docker compose start svc-catalogo
```

- **En la web** (http://localhost:8080), con OpenSearch detenido: buscar «chompa» → aviso turquesa «Resultados guardados hace N minutos» con los mismos resultados; buscar «ceramica» → aviso ámbar «Búsqueda básica» con «Cerámica de Chulucanas»; buscar «ceramika» → sin resultados y el aviso explica que la búsqueda básica no corrige errores de tipeo. Con svc-catalogo también detenido, la búsqueda nueva cae al nivel 4 (el aviso «La búsqueda por texto no está disponible ahora»; el árbol de categorías tampoco carga porque lo sirve el mismo svc-catalogo).
- **Qué observar:** las primeras solicitudes tardan hasta 800 ms (timeout de OpenSearch) más la búsqueda básica (si pasa de 1.2 s, la web muestra «La búsqueda está tardando más de lo normal…»); desde la 21.ª el interruptor está abierto y la cascada empieza al instante. Log: `BusquedaModoDegradado: interruptor abierto hacia OpenSearch`.
- **Recuperación:** `docker compose start opensearch`; a los 30 s el interruptor deja pasar una prueba y se cierra (log «Búsqueda recuperada»). La web, que vuelve a probar en segundo plano cada 30 s, muestra «La búsqueda completa volvió» con el botón «Ver resultados completos». Si el índice quedó vacío: `curl -X POST localhost:3007/v1/interno/reconstruccion -H 'X-Rol: admin-catalogo'`.
- **Medición válida en local:** el tiempo hasta el modo degradado (segundos, frente a 1 min), la respuesta inmediata con el circuito abierto y que la búsqueda por texto siga respondiendo (`modo` `cache` o `basico`) con OpenSearch caído. **No** se mide el 99.9% mensual (requiere Multi-AZ y operación real).

#### ESC-CAT-06 · Seguridad: XSS en la descripción (ADR-TAC-CAT-06)

Código: `servicios/svc-catalogo/src/adaptadores/salida/terceros/sanitizador-html.ts` (lista blanca `p, br, strong, em, ul, ol, li` sin atributos), usado en `src/dominio/casos-uso/productos.ts` y en el filtro `sanitizar` de `carga-masiva.ts`. Prueba: `servicios/svc-catalogo/test/integracion/xss.test.ts` con 118 cargas basadas en la hoja de evasión XSS de OWASP (`test/xss/cargas-xss.ts`), por el sanitizador, por la API (publicar → ficha) y por la carga masiva. Corre en `npm test` y en el CI.

```bash
npx vitest run test/integracion/xss.test.ts --root servicios/svc-catalogo   # 122 pruebas en verde
V=66666666-6666-4666-8666-666666666666
curl -s -X POST localhost:8080/v1/productos -H 'content-type: application/json' -H "X-Usuario-Id: $V" \
  -d '{"titulo":"Manta XSS","descripcion":"<p>Tejida <strong>a mano</strong></p><img src=x onerror=alert(1)><script>alert(2)</script>","precio":"10.00","stock":1,"categoriaId":"55555555-5555-4555-8555-555555555556"}'
curl -s localhost:8080/v1/productos/<productoId>     # "descripcion":"<p>Tejida <strong>a mano</strong></p>"
```

- **En la web:** abrir la ficha de «Manta XSS» (por categorías o por búsqueda): se ve el texto con negrita y no aparece ningún `alert`. La ficha inserta el HTML (`frontend/web-qhatu/src/paginas/paginas.tsx`, `dangerouslySetInnerHTML`) porque solo llega lo que dejó pasar la lista blanca (alternativa 1 del ADR: sanitizar al guardar).
- **Medición válida en local:** 0 de 118 cargas sobreviven (no depende del entorno).

#### ESC-CAT-08 · Interoperabilidad: `VendedorSuspendido` (ADR-TAC-CAT-08)

Código: `servicios/svc-catalogo/src/adaptadores/entrada/consumidores.ts` (cola `catalogo.vendedor-suspendido`), `src/dominio/casos-uso/eventos-entrantes.ts` (`vendedorSuspendido`: `evento_procesado`, un `UPDATE`, un `ProductoActualizado` por producto e invalidación de la caché) y `servicios/svc-busqueda/src/dominio/casos-uso.ts` (borra del índice lo no visible). Pruebas: `servicios/svc-catalogo/test/unit/dominio.test.ts` («VendedorSuspendido oculta todos sus productos…» y «ESC-CAT-08: tras VendedorSuspendido nada del vendedor queda visible, ni desde la caché») y `test/unit/mensajeria.test.ts` (contrato y DLQ).

Se usa el vendedor `6666…` del paso anterior, no el vendedor demo, para no ocultar la chompa en el resto de la demo. El evento se publica en `qhatu.eventos` con la API de la consola de RabbitMQ, igual que lo publicaría `svc-vendedores` (`POST /v1/vendedores/:id/suspension` con `X-Rol: analista` si el vendedor existe en su base). Crear `ev.mjs` en la raíz con:

```js
const v = '66666666-6666-4666-8666-666666666666';
const ahora = new Date().toISOString();
const evento = { eventId: crypto.randomUUID(), tipo: 'VendedorSuspendido', version: 1, ocurridoEn: ahora,
  productor: 'svc-vendedores', correlationId: crypto.randomUUID(),
  datos: { vendedorId: v, motivo: 'demo', suspendidoEn: ahora } };
const r = await fetch('http://localhost:15672/api/exchanges/%2F/qhatu.eventos/publish', {
  method: 'POST', headers: { authorization: 'Basic ' + btoa('qhatu:qhatu'), 'content-type': 'application/json' },
  body: JSON.stringify({ properties: { content_type: 'application/json' }, routing_key: 'VendedorSuspendido.v1',
    payload: JSON.stringify(evento), payload_encoding: 'string' }) });
console.log(new Date().toISOString(), await r.text()); // {"routed":true}
```

```bash
curl -s "localhost:8080/v1/busqueda?q=manta"                                   # «Manta XSS» visible antes
node ev.mjs                                                                    # hora de publicación
curl -s -o /dev/null -w "ficha %{http_code}\n" localhost:8080/v1/productos/<productoId>   # 404 (caché invalidada)
curl -s -X POST localhost:3000/v1/precios-stock/consultas -H 'content-type: application/json' \
  -d '{"productoIds":["<productoId>"]}'                                         # "estado":"no_disponible"
curl -s "localhost:8080/v1/busqueda?q=manta"                                   # 0 resultados en segundos
```

- **Medición válida en local:** el tiempo desde la publicación hasta que la búsqueda deja de mostrar el producto (segundos; la medida es 5 min o menos). Repetir el mismo evento no cambia nada (idempotencia con `evento_procesado`). Con miles de productos el tiempo depende de la máquina: no se reporta como cumplimiento a escala.

#### ESC-TRE-03 · Seguridad del canal en vivo (ADR-TRE-01, tema individual 2)

Sin cambios de código en esta entrega. Código: `servicios/svc-tiempo-real/src/dominio/avisos.ts` (destinatarios y difusión), `src/adaptadores/salida/canal/canal-local.ts` (cierra con 4401) y `src/adaptadores/salida/identidad/verificadores.ts`. Pruebas: `test/unit/avisos.test.ts` («envía {tipo, datos, ocurridoEn} solo a las conexiones del destinatario (ESC-TRE-03)», «VerificadorCognito usa el sub del JWT válido…») y `test/integracion/api-ws.test.ts` («rechaza la conexión sin usuarioId válido (código 4401)»).

```bash
npm test -w @qhatu/svc-tiempo-real
node -e "const w=new WebSocket('ws://localhost:3010/');w.onclose=e=>console.log('cerrado',e.code,e.reason)"   # cerrado 4401 No autorizado
node -e "const w=new WebSocket('ws://localhost:3010/?usuarioId=99999999-9999-4999-8999-999999999999');w.onmessage=m=>console.log('comprador',m.data)" &
node infra/local/demo/compra-en-vivo.mjs   # el vendedor recibe SubpedidoCreado; la conexión del comprador solo recibe «Conectado»
```

- **Medición válida en local:** 100% de conexiones sin identidad rechazadas y 0 avisos a otro usuario. **Limitación:** en local la identidad es `?usuarioId=` (sin Cognito); la validación del JWT (`VerificadorCognito`) solo tiene prueba unitaria. La reconexión (ESC-TRE-02) se muestra como complemento en 7.2.

## 8. Qué se puede medir en local y qué no

| Tipo de escenario | En local | Cómo presentarlo |
|---|---|---|
| Funcionalidad primaria, interoperabilidad (eventos, contratos, idempotencia) | Sí, sin diferencia con la nube | Mostrar el flujo y los estados (sección 6) |
| Seguridad (firmas, roles, sanitización, cifrado) | Sí | Comandos de 7.8 y pruebas automatizadas |
| Disponibilidad por degradación (interruptores, respaldos, colas, reintentos) | Sí, cualitativo | Bajar el contenedor y mostrar la respuesta (7.7) |
| Disponibilidad por redundancia (99.9% mensual, RTO/RPO, Multi-AZ, failover de RDS) | No | Declarar como no probado en local |
| Rendimiento (p95 con N usuarios o N solicitudes/s) | Solo la tendencia y la instrumentación | Mostrar el código que mide y la comparación relativa, con la advertencia de latencia; no reportar el número como cumplimiento del escenario |
| Estrés / saturación | Sí (mejor en local que en la nube por costo) | Reventar un servicio y ver que el sistema degrada sin perder datos; el número de saturación depende de la máquina |
| Despliegue (blue/green, tiempo del pipeline, cambio en producción en 30 min) | No (solo pilotaje) | Declarar como no probado en local |
| Mantenibilidad (días-persona, cambios por módulo) | Sí, no depende del entorno | Mostrar la estructura del código y el cambio |

## 9. Problemas comunes

- **Un servicio no queda `healthy`:** `docker compose logs <servicio>`. Si la base se creó con una versión anterior del compose y falta una base lógica, `docker compose down -v` y volver a subir.
- **OpenSearch se reinicia:** asignar más memoria a Docker (6 GB o más).
- **`403 Rol no autorizado` al usar `svc-pedidos` directo en 3002:** agregar `-H 'X-Rol: comprador'` (o `vendedor` para `/v1/vendedor/*`), o usar el gateway local en 8080, que lo agrega.
- **Puerto ocupado:** cambiar `POSTGRES_PUERTO`/`REDIS_PUERTO` en `.env` o detener el proceso que lo usa.
- **Cambios en el código no se reflejan:** `docker compose up -d --build <servicio>`.

## 10. Módulo 1 (ALMEYDA): Pedidos y Notificaciones

Escenarios que se presentan, con su prueba automatizada y su demo local. Las pruebas de los escenarios corren sin Docker:

```bash
npm test -w @qhatu/svc-pedidos         # incluye test/escenarios/esc-ped-01, 05 y 10
npm test -w @qhatu/svc-notificaciones  # incluye el bloque «ESC-PED-02: reintentos con espera creciente»
```

Variables de los comandos: `C=99999999-9999-4999-8999-999999999999` (comprador demo) y `P=11111111-1111-4111-8111-111111111111` (chompa, S/ 59.90).

### 10.1 ESC-PED-01 (Disponibilidad): Logística no responde en el checkout

Código: `servicios/svc-pedidos/src/adaptadores/salida/rest/clientes-rest.ts` (`ClienteLogistica`: timeout de 800 ms y tarifa de respaldo tomada de `TARIFAS_RESPALDO`), `src/observabilidad/metricas.ts` (`pedidos_cotizacion_respaldo_total`) y `migraciones/003_tarifa_respaldo.sql` (marca `tarifa_respaldo` del subpedido). Prueba: `test/escenarios/esc-ped-01-tarifa-respaldo.test.ts` (con Logística colgada corta a los 800 ms; con Logística caída, 20 de 20 checkouts responden 201).

```bash
docker compose stop svc-logistica
curl -s -X PUT localhost:8080/v1/carrito/items/$P -H 'content-type: application/json' -H "X-Usuario-Id: $C" -d '{"cantidad":1}'
curl -s -w '\n%{http_code} %{time_total}s\n' -X POST localhost:8080/v1/pedidos -H 'content-type: application/json' \
  -H "X-Usuario-Id: $C" -H "Idempotency-Key: respaldo-$(date +%s)" \
  -d '{"direccionEntrega":{"distrito":"Surco","direccion":"Av. Primavera 1"},"contacto":{"correo":"c@example.com"}}'
docker compose logs svc-pedidos | grep cotizacion_respaldo_usada | tail -1
curl -s localhost:3002/metricas | grep pedidos_cotizacion_respaldo_total
docker compose start svc-logistica
```

Qué observar: `201` con `"envio":"12.00"` (tarifa de Surco) y `"tarifaRespaldo":true` en el subpedido, el log `cotizacion_respaldo_usada` y el contador. Con Logística arriba, el mismo checkout devuelve `"tarifaRespaldo":false`. Medición: 0 checkouts bloqueados (cualitativa, válida en local). La «tasa de éxito de 99% en Cyber» no se valida en local. Con el contenedor detenido, en Docker el nombre `svc-logistica` deja de resolverse y el cliente corta por el timeout de 800 ms: el log trae `"motivo":"tiempo_agotado"` y el checkout completo tarda ~0.85 s (medido el 03/12). La prueba automatizada cubre además el Logística colgado.

### 10.2 ESC-PED-02 (Disponibilidad): el proveedor de mensajería no está disponible (Ambassador + reintentos)

Código: `servicios/notificaciones-ambassador/src/enviador.ts` y `src/resiliencia/politicas.ts` (reintentos, circuito y límite de tasa); `servicios/svc-notificaciones/src/adaptadores/entrada/consumidor-eventos.ts` (colas `notificaciones.reintento-30s/-1m/-2m/-4m/-5m`, 48 intentos y luego la DLQ; contador `notificaciones_dlq_total`); `src/dominio/notificador.ts` (registro del envío e idempotencia por `eventId:canal`). Pruebas: `svc-notificaciones/test/unit/mensajeria.test.ts` (bloque ESC-PED-02) y `notificaciones-ambassador/test/unit/resiliencia.test.ts`.

1. Circuito del ambassador: comandos de la sección 7.3 (502, luego `503 circuito_abierto`, y `/salud` con `"correo":"abierto"`).
2. 0 notificaciones perdidas:

```bash
AMBASSADOR_PORCENTAJE_FALLAS=100 docker compose up -d notificaciones-ambassador
node infra/local/demo/compra-en-vivo.mjs        # el pedido llega a "pagado" aunque el proveedor esté caído
docker compose exec postgres psql -U qhatu -d pedidos -c "select tipo,canal,estado,creado_en from notificaciones.envio order by id desc limit 6"   # FALLIDO
# consola de RabbitMQ (http://localhost:15672): el mensaje espera en notificaciones.reintento-30s o -1m
AMBASSADOR_PORCENTAJE_FALLAS=0 docker compose up -d notificaciones-ambassador
# esperar el siguiente reintento (de 30 s a 5 min según el intento) y repetir la consulta: ENVIADO
```

Qué observar: el checkout no se bloquea, los envíos pasan de `FALLIDO` a `ENVIADO` sin duplicarse y `notificaciones.transaccional.dlq` queda vacía. Medición: tiempo entre restablecer el proveedor y la fila `ENVIADO` (columna `creado_en`), acotado por la espera de la cola en curso (máximo 5 min). Es una medición local del mecanismo, no del «99% en 15 min» con tráfico real. Los 48 intentos (unas 3.7 h) y la alarma SNS no se muestran en vivo: los cubren la prueba automatizada y el contador `notificaciones_dlq_total`.

### 10.3 ESC-PED-05 (Seguridad): precio manipulado en el checkout

Código: `servicios/svc-pedidos/src/dominio/casos-uso/checkout.ts` (compara con `POST /v1/precios-stock/consultas` de Catálogo, sin caché), `src/dominio/errores.ts` (`PrecioNoCoincideError`), `src/app.ts` (409 con `preciosVigentes`). Prueba: `test/escenarios/esc-ped-05-precio.test.ts` (409, 0 pedidos, 0 cobros, log y métrica).

```bash
curl -s -w '\n%{http_code}\n' -X POST localhost:8080/v1/pedidos -H 'content-type: application/json' \
  -H "X-Usuario-Id: $C" -H "Idempotency-Key: manipulado-$(date +%s)" \
  -d '{"items":[{"productoId":"11111111-1111-4111-8111-111111111111","cantidad":1,"precio":"1.00"}],"direccionEntrega":{"distrito":"Miraflores","direccion":"Av. Larco 1"},"contacto":{"correo":"c@example.com"}}'
docker compose logs svc-pedidos | grep precio_no_coincide | tail -1
curl -s localhost:3002/metricas | grep pedidos_precio_no_coincide_total
curl -s localhost:8080/v1/pedidos -H "X-Usuario-Id: $C" | grep -c '"precioUnitario":"1.00"'   # 0
```

Qué observar: `409` con `preciosVigentes` (`precioEnviado` 1.00 y `precioVigente` 59.90), el log `precio_no_coincide`, el contador y ningún pedido con precio 1.00. Medición válida en local (es funcional). La web no envía el precio mostrado, así que el caso se provoca con `curl`.

### 10.4 ESC-PED-07 (Interoperabilidad): `PagoConfirmado` duplicado

Código: `servicios/svc-pedidos/src/dominio/casos-uso/saga-compra.ts` (`alConfirmarPago`), `src/adaptadores/salida/postgres/outbox-pg.ts` (`evento_procesado` en la misma transacción), `repositorio-pedidos-pg.ts` (`UPDATE … WHERE estado = origen`) y `src/adaptadores/entrada/consumidor-eventos.ts` (`ack` después del commit). Pruebas: `test/unit/dominio.test.ts` («confirma el pedido una sola vez… (ESC-PED-07)») y `test/integracion/postgres.test.ts` (se omite sin base).

1. `node infra/local/demo/compra-en-vivo.mjs` y anotar el `pedidoId` (queda `pagado`).
2. Copiar el evento original: `docker compose exec postgres psql -U qhatu -d pagos -At -c "select contenido from outbox where tipo='PagoConfirmado' order by id desc limit 1"`.
3. Publicarlo dos veces desde la consola de RabbitMQ (http://localhost:15672 → Exchanges → `qhatu.eventos` → Publish message, routing key `PagoConfirmado.v1`).
4. Comprobar:

```bash
docker compose exec postgres psql -U qhatu -d pedidos -c "select estado_destino, count(*) from historial_estado where entidad_id='<pedidoId>' group by 1"   # pagado: 1
docker compose exec postgres psql -U qhatu -d pedidos -c "select count(*) from outbox where tipo='SubpedidoCreado' and contenido->'datos'->>'pedidoId'='<pedidoId>'"   # 1 por subpedido
docker compose exec postgres psql -U qhatu -d pedidos -c "select h.creado_en - p.creado_en as checkout_a_pagado from historial_estado h join pedido p on p.id = h.entidad_id where h.entidad_id='<pedidoId>' and h.estado_destino='pagado'"
```

Qué observar: una sola transición a `pagado` y un `SubpedidoCreado` por subpedido pese a los duplicados; `docker compose logs svc-pedidos` no muestra errores. Medición: el tiempo del checkout a `pagado` (incluye la pasarela simulada; alrededor de 1 s en local) es indicativo: los «5 s desde el evento» se miden sin latencia de red real.

### 10.5 ESC-PED-10 (Mantenibilidad): nuevo estado «listo para recojo»

Código: tabla `transicion_estado` (`servicios/svc-pedidos/migraciones/001_pedidos.sql` y `002_disputas.sql`), cargada al iniciar por `src/index.ts` en `MaquinaEstados` (`src/dominio/estados.ts`). Prueba: `test/escenarios/esc-ped-10-transiciones.test.ts`, que lee las migraciones y genera un caso por cada par de estados; el ejemplo `test/escenarios/fixtures/004_listo_para_recojo.sql` agrega el estado nuevo solo con filas.

```bash
npx vitest run --root servicios/svc-pedidos test/escenarios/esc-ped-10 --reporter=verbose
docker compose exec postgres psql -U qhatu -d pedidos -c "select * from transicion_estado order by entidad, estado_origen"
```

Qué observar: unas 60 transiciones generadas desde la tabla (todas aprobadas) y el caso «agregar listo para recojo» con más casos generados que también pasan. Medición: 100% de las pruebas de regresión del flujo aprobadas (válida en local, no depende del entorno). Los «3 días-persona» no se miden. Límite honesto: para usar el estado en producción también hay que agregarlo al tipo `EstadoPedido`, a la copia en memoria `TRANSICIONES_POR_DEFECTO` (la prueba falla si no coincide con la tabla) y, si lo dispara un evento nuevo, a su consumidor.

### 10.6 Qué no se demuestra en local (módulo 1)

No se presentan ESC-PED-03 (p95 con 5,000 usuarios: rendimiento en la nube), ESC-PED-04 (cola de campañas: no implementada), ESC-PED-06, 08, 09 y 11. Se declaran en la sección «Lo que se presenta» de la documentación.
