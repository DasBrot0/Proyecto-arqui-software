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
| Producto agotado | `22222222-2222-4222-8222-222222222222` «Cerámica de Chulucanas» (stock 0) |
| Producto inactivo | `33333333-3333-4333-8333-333333333333` «Café de Villa Rica» |
| Couriers | `courier-rapido` y `courier-andino` (modo `API`), `courier-provincia` (modo `ARCHIVO`) |

En la Web Qhatu el usuario se cambia con `localStorage.setItem('qhatu.usuario', '<uuid>')` y el vendedor del panel en vivo con `qhatu.vendedor`.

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
(async()=>{for(let i=0;i<7;i++){const r=await fetch('http://localhost:9100/v1/mensajes',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({canal:'correo',destinatario:'a@example.com',plantilla:'pago_confirmado',datos:{},idempotencyKey:'demo-'+Date.now()+i})});console.log(i,r.status,await r.text())}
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

### 7.5 Compensating Transaction — `svc-pagos` (ESC-PAG-01)

Reembolso idempotente con asiento de reverso cuando un pedido pagado se cancela o una disputa se resuelve a favor del comprador.

```bash
curl -s -X POST localhost:8080/v1/pedidos/<pedidoId>/cancelacion -H 'content-type: application/json' \
  -H 'X-Usuario-Id: 99999999-9999-4999-8999-999999999999' -d '{"motivo":"demo"}'
# a los segundos: el pedido queda "reembolsado"
docker compose exec postgres psql -U qhatu -d pagos -c "select * from compensaciones"
```

Observar: `PedidoCancelado` → Pagos registra la compensación y publica `ReembolsoEmitido` → Pedidos marca `reembolsado`, Catálogo repone stock, Logística anula la guía. `PASARELA_SIMULADA_RESULTADO=rechazado docker compose up -d svc-pagos` demuestra la rama `PagoRechazado` (el pedido se cancela sin cobro).

### 7.6 Strangler Fig y Pipe-and-Filter — `svc-logistica` / `logistica-importador`

`courier.modo_integracion` (`ARCHIVO` | `API`) decide por courier si los estados llegan por archivo (importador) o por webhook firmado.

```bash
docker compose exec postgres psql -U qhatu -d logistica -At -c \
  "select guia from envio where courier_id='courier-provincia' and estado='GUIA_GENERADA' limit 1"
# con esa guía (p. ej. ARC-4AB4C29A):
printf 'guia,estado,fecha,evidencia_tipo,evidencia_ref\nARC-4AB4C29A,20,2026-12-03T10:00:00Z,,\nARC-4AB4C29A,40,2026-12-03T12:00:00Z,firma,firma-demo-001\n' \
  > infra/local/archivos-couriers/courier-provincia/entrega.csv
docker compose --profile importador run --rm logistica-importador
```

Observar el reporte «Importación de estados terminada» (filas aplicadas y rechazadas), el archivo movido a `procesados/`, el envío en `ENTREGADO` y `EntregaConfirmada` en Pedidos, Pagos y Vendedores. Migrar un courier: `PATCH /v1/couriers/courier-provincia {"modoIntegracion":"API"}` con `X-Rol: coordinador`; desde ahí el importador lo ignora y su webhook (`POST /v1/webhooks/couriers/:id` con firma HMAC) queda activo.

### 7.7 Disponibilidad: interruptores y respaldos

| Escenario | Cómo provocarlo | Qué observar |
|---|---|---|
| ESC-PED-01: Logística no responde en el checkout | `docker compose stop svc-logistica`, hacer un checkout a Miraflores | `201` con `"envio":"10.00"` (tarifa de respaldo) y log «Cotización no disponible; se usa la tarifa de respaldo». `docker compose start svc-logistica` |
| ESC-CAT-01: falla el índice de búsqueda | Paso a paso en 7.12 | `503 {"modo":"degradado"}` con `Retry-After: 30`; la web muestra el árbol de categorías y las fichas siguen abriendo |
| Courier con API caído | `COURIERS_PORCENTAJE_FALLAS=100 docker compose up -d svc-logistica` | métrica `courier_interruptor_abierto` y reasignación al siguiente courier |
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

### 7.12 Módulo 3 (LUNA): escenarios presentados

Escenarios con la cadena completa (escenario → ADR → código → prueba → demo): ESC-CAT-03 (rendimiento con Cache-Aside, demo en [7.1](#71-cache-aside--svc-catalogo-esc-cat-03-esc-cat-01-esc-ped-05-esc-cat-07)) y los cuatro de abajo. Antes de empezar: stack arriba (sección 2) y, en otra terminal, `docker compose logs -f svc-busqueda svc-catalogo svc-tiempo-real`.

#### ESC-CAT-01 · Disponibilidad: búsqueda degradada (ADR-TAC-CAT-01 + Cache-Aside)

Código: `servicios/svc-busqueda/src/adaptadores/salida/opensearch/indice-con-interruptor.ts` (800 ms; 50% de fallas en 10 s con al menos 20 solicitudes; prueba cada 30 s), `servicios/svc-busqueda/src/app.ts` (503 con `Retry-After: 30`), `servicios/svc-catalogo/src/api/rutas.ts` (`GET /v1/categorias` y `GET /v1/categorias/:id/productos`) y `frontend/web-qhatu/src/componentes/navegacion-categorias.tsx`. Pruebas: `npm test -w @qhatu/svc-busqueda` (`test/integracion/api.test.ts`: «ESC-CAT-01: tras 20 fallas abre el interruptor…» y el 503 con `Retry-After`) y `npm test -w @qhatu/svc-catalogo` (`test/integracion/api.test.ts`: «ESC-CAT-01: lista los productos visibles de una categoría…»).

```bash
docker compose stop opensearch
for i in $(seq 1 22); do curl -s -o /dev/null -w "%{http_code} %{time_total}s\n" "localhost:8080/v1/busqueda?q=chompa"; done
curl -si "localhost:8080/v1/busqueda?q=chompa" | grep -iE "^HTTP|retry-after|modo"   # 503, Retry-After: 30, {"modo":"degradado"}
curl -s localhost:3007/metricas | grep busqueda_modo_degradado                        # 1
curl -s localhost:8080/v1/categorias                                                  # árbol (Redis cat:categorias)
curl -s localhost:8080/v1/categorias/55555555-5555-4555-8555-555555555556/productos   # Textiles → Chompa de alpaca
```

- **En la web** (http://localhost:8080): buscar «chompa» → aparece «La búsqueda por texto no está disponible ahora; vuelve a intentar en 30 s» con el árbol Artesanía › Textiles y Alimentos; clic en «Textiles» → «Chompa de alpaca» → la ficha abre (servida con Cache-Aside, ver 7.1).
- **Qué observar:** las primeras solicitudes tardan hasta 800 ms (timeout); desde la 21.ª el 503 es inmediato (interruptor abierto) y el log dice `BusquedaModoDegradado: interruptor abierto hacia OpenSearch`.
- **Recuperación:** `docker compose start opensearch`; a los 30 s el interruptor deja pasar una prueba y se cierra (log «Búsqueda recuperada»); el botón «Reintentar búsqueda» vuelve a mostrar resultados. Si el índice quedó vacío: `curl -X POST localhost:3007/v1/interno/reconstruccion -H 'X-Rol: admin-catalogo'`.
- **Medición válida en local:** el tiempo hasta el modo degradado (segundos, frente a 1 min) y la respuesta inmediata con el circuito abierto. **No** se mide el 99.9% mensual (requiere Multi-AZ y operación real).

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

Sin cambios de código en esta entrega. Código: `servicios/svc-tiempo-real/src/dominio/avisos.ts` (destinatarios y difusión), `src/adaptadores/salida/canal/canal-local.ts` (cierra con 4401) y `src/adaptadores/entrada/verificadores.ts`. Pruebas: `test/unit/avisos.test.ts` («envía {tipo, datos, ocurridoEn} solo a las conexiones del destinatario (ESC-TRE-03)», «VerificadorCognito usa el sub del JWT válido…») y `test/integracion/api-ws.test.ts` («rechaza la conexión sin usuarioId válido (código 4401)»).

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
