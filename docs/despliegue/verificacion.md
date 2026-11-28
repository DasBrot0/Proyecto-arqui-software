# 7. Verificación posterior al despliegue

[⬅️ CI/CD](cicd.md) | [Índice](README.md) | [Siguiente: Destruir todo ➡️](destruir.md)

Prepara las variables (desde la raíz del repositorio):

```bash
export ENTORNO=demo
TF="terraform -chdir=infra/terraform/entornos/$ENTORNO"
WEB=$($TF output -raw url_web)
API=$($TF output -raw url_api)
WS=$($TF output -raw url_websocket)
echo "$WEB"; echo "$API"; echo "$WS"
```

## 1. URLs

| Qué | Dónde | Esperado |
|---|---|---|
| PWA (Web Qhatu) | `terraform output url_web` | Carga la página de inicio |
| Back-office | `terraform output url_backoffice` | Carga la pantalla del back-office |
| HTTP API | `terraform output url_api` | Responde las rutas `/v1/...` |
| WebSocket API | `terraform output url_websocket` | Acepta `wss://...?token=<JWT>` |
| Inicio de sesión de Cognito | `terraform output cognito` (campo `dominio`) | Hosted UI de Cognito |

## 2. Salud de los servicios

```bash
# Tareas en ejecución vs deseadas
aws ecs describe-services --cluster qhatu-$ENTORNO \
  --services $(aws ecs list-services --cluster qhatu-$ENTORNO --query 'serviceArns[]' --output text | xargs -n1 basename) \
  --query 'services[].[serviceName,runningCount,desiredCount,deployments[0].rolloutState]' --output table

# Destinos sanos en el ALB y el NLB (healthcheck GET /salud)
for tg in $(aws elbv2 describe-target-groups --query "TargetGroups[?starts_with(TargetGroupName, 'q-$ENTORNO')].TargetGroupArn" --output text); do
  echo "$(basename "$tg"): $(aws elbv2 describe-target-health --target-group-arn "$tg" \
    --query 'TargetHealthDescriptions[].TargetHealth.State' --output text)"
done
```

Todos los servicios deben tener `runningCount = desiredCount` y sus destinos en `healthy` (en blue/green, el grupo *green* queda vacío fuera de un despliegue; es normal).

## 3. Pruebas con curl (smoke tests)

### Lecturas públicas (sin token)

```bash
curl -s -o /dev/null -w "PWA: %{http_code}\n" "$WEB"
curl -s "$API/v1/categorias" | jq '.[0:3]'
curl -s "$API/v1/busqueda?q=mochila" | jq . | head -20
curl -s "$API/v1/busqueda?q=mochila&modo=hibrido" | jq . | head -20
```

Esperado: `200` y datos del catálogo de demostración. Si la búsqueda devuelve vacío, el índice aún no se llenó: se llena al consumir `ProductoActualizado` (crea o edita un producto) o con la reconstrucción (ver [Problemas comunes](problemas-comunes.md#la-búsqueda-devuelve-vacío)).

### Rutas con usuario

En **staging/produccion** (JWT obligatorio):

```bash
CLIENTE=$($TF output -json cognito | jq -r .clientes.web)
TOKEN=$(aws cognito-idp initiate-auth --client-id "$CLIENTE" --auth-flow USER_PASSWORD_AUTH \
  --auth-parameters USERNAME=comprador@qhatu.test,PASSWORD='Qhatu-Demo-2026' \
  --query AuthenticationResult.IdToken --output text)

curl -s -o /dev/null -w "Sin token: %{http_code}\n" "$API/v1/carrito"                                  # 401
curl -s -o /dev/null -w "Con token: %{http_code}\n" -H "Authorization: Bearer $TOKEN" "$API/v1/carrito"  # 200
```

En **demo** (sin JWT exigido, como en local):

```bash
curl -s -H 'X-Usuario-Id: 99999999-9999-4999-8999-999999999999' "$API/v1/carrito" | jq
```

### Webhooks firmados

```bash
# Sin firma: el servicio lo rechaza (el API Gateway no exige JWT en webhooks; los valida svc-pagos con HMAC)
curl -s -o /dev/null -w "Webhook sin firma: %{http_code}\n" -X POST "$API/v1/webhooks/pasarela" -d '{}'   # 401
```

### Rutas internas no publicadas

```bash
curl -s -o /dev/null -w "/mcp: %{http_code}\n" "$API/mcp"                                   # 404
curl -s -o /dev/null -w "interno: %{http_code}\n" "$API/v1/interno/productos"               # 404
```

`/mcp` y `/v1/interno/*` solo existen dentro de la VPC.

### Asistente

```bash
curl -s -X POST "$API/v1/asistente/consultas" \
  -H "Authorization: Bearer $TOKEN" -H 'X-Usuario-Id: 99999999-9999-4999-8999-999999999999' \
  -H 'content-type: application/json' -d '{"mensaje":"Quiero audífonos baratos"}' | jq
```

Esperado: `respuesta`, `productos` y `herramientasUsadas` (con el modelo simulado en demo). La consulta 11 del mismo minuto devuelve `429`.

### Flujo completo

Abre la PWA, agrega productos al carrito, haz el checkout (la pasarela simulada aprueba el pago) y revisa el pedido. En CloudWatch Logs (`/qhatu/qhatu-<entorno>/<servicio>`) puedes seguir el recorrido de los eventos: `SubpedidoCreado` en svc-logistica, `PagoConfirmado` en svc-catalogo y svc-pedidos, etc.

## 4. Prueba del WebSocket

Necesitas un token de Cognito de un **vendedor** (svc-tiempo-real lo valida en `$connect`):

```bash
TOKEN_V=$(aws cognito-idp initiate-auth --client-id "$CLIENTE" --auth-flow USER_PASSWORD_AUTH \
  --auth-parameters USERNAME=vendedor@qhatu.test,PASSWORD='Qhatu-Demo-2026' \
  --query AuthenticationResult.IdToken --output text)

npx wscat -c "$WS?token=$TOKEN_V"
# Conectado. Envía el ping que usa la web cada 5 minutos:
> {"accion":"ping"}
```

Esperado:
- Sin token o con un token inválido, la conexión se rechaza (`401`).
- Con token, la conexión queda abierta. Si un comprador compra un producto de ese vendedor, llega un mensaje `{"tipo":"SubpedidoCreado","datos":{...},"ocurridoEn":"..."}` y luego `PagoConfirmado`.

Para revisar del lado del servidor:

```bash
aws logs tail /qhatu/qhatu-$ENTORNO/svc-tiempo-real --since 10m --follow
aws logs tail /qhatu/qhatu-$ENTORNO/api-websocket --since 10m        # logs de acceso de la WebSocket API
```

## 5. Prueba de conmutación por error (solo produccion)

Para la demo final, muestra que el sistema sigue atendiendo cuando falla una zona. Deja corriendo un monitor en otra terminal:

```bash
while true; do
  printf "%s %s\n" "$(date +%T)" "$(curl -s -o /dev/null -w '%{http_code} %{time_total}s' "$API/v1/categorias")"
  sleep 1
done
```

### a) Conmutación de RDS (Multi-AZ)

```bash
aws rds reboot-db-instance --db-instance-identifier qhatu-produccion-compartida --force-failover
aws rds describe-events --source-type db-instance --source-identifier qhatu-produccion-compartida --duration 30 \
  --query 'Events[].[Date,Message]' --output table
```

Esperado: la instancia en espera (zona b) pasa a principal en 1-2 minutos, sin cambiar el endpoint. Puede haber algunos errores durante la conmutación; luego el monitor vuelve a `200`. El tema SNS de alertas notifica el evento `failover`. Repite con `qhatu-produccion-pagos` para la base de pagos.

### b) Tareas de una zona caídas

```bash
ZONA=sa-east-1a
for t in $(aws ecs list-tasks --cluster qhatu-produccion --desired-status RUNNING --query 'taskArns[]' --output text); do
  az=$(aws ecs describe-tasks --cluster qhatu-produccion --tasks "$t" --query 'tasks[0].availabilityZone' --output text)
  [ "$az" = "$ZONA" ] && aws ecs stop-task --cluster qhatu-produccion --task "$t" --reason "prueba de failover" >/dev/null && echo "detenida $t"
done
```

Esperado: el ALB deja de enviar tráfico a las tareas detenidas y sigue respondiendo con las de la otra zona; ECS lanza tareas nuevas en pocos minutos.

### c) Conmutación de Redis (opcional)

```bash
aws elasticache test-failover --replication-group-id qhatu-produccion --node-group-id 0001
```

Esperado: la réplica pasa a principal; el carrito sigue funcionando (la caché del catálogo degrada a leer de PostgreSQL mientras tanto).

[⬅️ CI/CD](cicd.md) | [Índice](README.md) | [Siguiente: Destruir todo ➡️](destruir.md)
