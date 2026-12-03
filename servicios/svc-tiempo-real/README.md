# svc-tiempo-real

Avisos en vivo para la Web Qhatu (ADR-TRE-01): el panel del vendedor recibe los subpedidos nuevos y los pagos confirmados, y comprador y vendedor ven el estado de una disputa, sin recargar. El aviso no tiene garantía de entrega: el estado siempre se lee por REST y WhatsApp o correo siguen llegando.

- **Módulo:** transversal (tema individual 2 de LUNA; 8.3, componentes en 10.3).
- **Base de datos:** ninguna. Registro de conexiones en Redis (`ws:`).
- **Tecnología:** Node.js 22 + TypeScript + Express, consumidor AMQP, `@aws-sdk/client-apigatewaymanagementapi`, `aws-jwt-verify` y `ws` (canal local).

## Capas y puertos

- Dominio (`src/dominio/avisos.ts`): `AvisosTiempoReal` con el registro de conexiones (`$connect`, `$disconnect`, `ping`) y la difusión de avisos. Puertos `RegistroConexiones`, `CanalTiempoReal` y `VerificadorIdentidad`.
- Entrada: API de conexiones y consumidor de la cola `tiempo-real.eventos` (+ `tiempo-real.eventos.dlq`), enlazada a `qhatu.eventos` con `SubpedidoCreado.v1`, `PagoConfirmado.v1`, `DisputaAbierta.v1` y `DisputaResuelta.v1`. Valida cada evento contra su contrato; sin tabla `evento_procesado` (un duplicado solo repite un aviso efímero).
- Salida: `RegistroConexionesRedis` (`ws:usuario:{usuarioId}` = conjunto de `connectionId`, `ws:conexion:{connectionId}` = `usuarioId`, vencimiento 7200 s renovado con cada ping), `CanalApiGateway` (`POST @connections/{connectionId}`; `410 Gone` → borra la conexión), `CanalLocal` (servidor `ws`), `VerificadorCognito` y `VerificadorLocal`.

Mensaje: `{ "tipo": "SubpedidoCreado", "datos": { … }, "ocurridoEn": "…" }` (`tipo` = nombre del evento). Destinatarios: `SubpedidoCreado` → `vendedorId`; `PagoConfirmado` → `vendedorIds` (si falta, se descarta); disputas → `vendedorId` y `compradorId`. Cada aviso va solo a las conexiones del destinatario.

## API (integraciones de la API Gateway WebSocket API)

| Ruta WebSocket | Integración | Respuesta |
| --- | --- | --- |
| `$connect` | `POST /v1/conexiones?token=<JWT>` con `X-Connection-Id` | `200 { connectionId, usuarioId }`; `401` (la API Gateway rechaza la conexión); `400` sin `connectionId`. |
| `$disconnect` | `DELETE /v1/conexiones/{connectionId}` | `204` |
| `ping` (`$request.body.accion`) | `POST /v1/conexiones/{connectionId}/ping` | `200 { tipo: "pong" }` o `404` si la conexión ya no está registrada. |

El token se acepta también como `Authorization: Bearer` o en el cuerpo; `connectionId`, en el cuerpo. Con `COGNITO_USER_POOL_ID` y `COGNITO_CLIENT_ID` se valida el JWT (firma, emisor, audiencia y vencimiento; el usuario es el `sub`); sin ellos (local) se confía en `?usuarioId=`, como `X-Usuario-Id` en los demás servicios. `GET /salud`, `GET /salud/lista` (Redis) y `GET /metricas` (`tiempo_real_avisos_total{tipo,resultado}`, `tiempo_real_conexiones_total{operacion}`).

## Canal local

Con `CANAL_TIEMPO_REAL=local`, un servidor `ws` en el puerto 3010 hace el papel de la WebSocket API: `ws://localhost:3010/?usuarioId=<uuid>` registra la conexión, `{"accion":"ping"}` responde `pong` y al cerrar se borra. Una conexión sin `usuarioId` válido se cierra con el código 4401. Mantiene los sockets en memoria: solo para local.

## Variables

`PORT`, `CANAL_TIEMPO_REAL` (`local` por defecto o `apigateway`), `PUERTO_WS_LOCAL` (3010), `APIGW_ENDPOINT_CONEXIONES` (obligatoria con `apigateway`), `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `REDIS_URL`, `RABBITMQ_URL`, `CONTRATOS_DIR` (opcional). Ver `.env.example`.

## Ejecutar

```bash
docker compose --profile app up -d --build   # desde la raíz: HTTP en 3009 y ws en 3010
```

Pruebas: `npm test -w @qhatu/svc-tiempo-real` (destinatarios, difusión y 410, consumidor con los contratos reales, registro Redis con doble, canal API Gateway con cliente simulado, verificadores, API con supertest y un cliente `ws` real contra el canal local). Imagen (contexto en la raíz): `docker build -f servicios/svc-tiempo-real/Dockerfile -t qhatu/svc-tiempo-real .`.
