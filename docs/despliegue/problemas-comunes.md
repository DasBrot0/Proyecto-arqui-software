# 9. Problemas comunes y soluciones

[⬅️ Destruir todo](destruir.md) | [Índice](README.md)

Primero mira **los eventos del servicio** y **los logs**: casi todos los problemas se explican ahí.

```bash
aws ecs describe-services --cluster qhatu-$ENTORNO --services <servicio> --query 'services[0].events[:10].[createdAt,message]' --output table
aws ecs list-tasks --cluster qhatu-$ENTORNO --service-name <servicio> --desired-status STOPPED --query 'taskArns[:3]' --output text \
  | xargs aws ecs describe-tasks --cluster qhatu-$ENTORNO --query 'tasks[].[stoppedReason,containers[].reason]' --tasks
aws logs tail /qhatu/qhatu-$ENTORNO/<servicio> --since 30m
```

## Índice rápido

| Síntoma | Ir a |
|---|---|
| `apply` falla por límites de la cuenta | [Cuotas](#cuotas-y-límites-de-la-cuenta) |
| Tareas detenidas con `CannotPullContainerError` | [Fargate no puede bajar la imagen](#fargate-no-puede-bajar-la-imagen-de-ecr) |
| `ResourceInitializationError: unable to pull secrets` | [Secretos no encontrados](#secretos-no-encontrados) |
| Tareas que arrancan y se reinician | [Healthcheck fallando](#el-healthcheck-falla) |
| `password authentication failed` / `database does not exist` | [Bases de datos](#password-authentication-failed-o-database-does-not-exist) |
| `AccessDeniedException` de Bedrock | [Bedrock](#bedrock-accessdeniedexception-o-validationexception) |
| Error de CORS en el navegador | [CORS](#cors-en-el-navegador) |
| `401` en todas las rutas | [401 Unauthorized](#401-en-todas-las-rutas) |
| `410 Gone` en svc-tiempo-real | [WebSocket](#410-gone-al-enviar-por-websocket) |
| La conexión WebSocket se cierra al abrir | [WebSocket](#la-conexión-websocket-se-rechaza-al-abrir) |
| La búsqueda devuelve vacío | [Índice vacío](#la-búsqueda-devuelve-vacío) |
| CodeDeploy revierte siempre | [CodeDeploy](#codedeploy-revierte-o-no-avanza) |

## Cuotas y límites de la cuenta

- **`You've reached the limit on the number of vCPUs`** (Fargate): pide más en **Service Quotas → AWS Fargate → Fargate On-Demand vCPU resource count** (o *Spot* en demo). Mientras tanto, baja `min` en `servicios` del tfvars.
- **`The maximum number of addresses has been reached`**: cuota de IPs elásticas (5 por defecto). Libera las que no uses o pide más.
- **`AddressLimitExceeded`, `VpcLimitExceeded`**: 5 VPC por región; borra VPC viejas.
- **Errores de cuenta o de tipo de instancia no soportado** en una cuenta del plan gratuito al crear `produccion`: algunos tamaños no están permitidos en ese plan. Pasa al plan de pago (los créditos se conservan; ver [Cuenta y costos](cuenta-y-costos.md#4-plan-gratuito-y-plan-de-pago)).
- **`mq.t3.micro is not supported`**: ese tipo ya no se puede usar en brokers nuevos; los tfvars usan `mq.m7g.medium`.
- **OpenSearch: `Before you can proceed, you must enable a service-linked role`**: crea el rol vinculado (`crear_rol_opensearch = true` en bootstrap) o `aws iam create-service-linked-role --aws-service-name opensearchservice.amazonaws.com`.
- **WebSocket API: `CloudWatch Logs role ARN must be set in account settings`**: aplica `bootstrap/` (crea el rol de logs de API Gateway).

## Fargate no puede bajar la imagen de ECR

`CannotPullContainerError` o `ResourceInitializationError: ... failed to fetch ... i/o timeout`:

1. **La imagen no existe**: la definición de tarea apunta a `...:pendiente` porque no se publicó la imagen antes del `apply`. Publica con `scripts/publicar-imagenes.sh` y vuelve a hacer `apply` (o despliega con el pipeline).
2. **Sin ruta a ECR**: en `demo` no hay NAT, así que Fargate solo llega a ECR por los **endpoints de VPC**. Deben existir `ecr.api`, `ecr.dkr` (interfaz) y `s3` (gateway; las capas de la imagen se bajan de S3), con DNS privado activo, y el security group de los endpoints debe aceptar 443 desde la VPC. Compruébalo:

   ```bash
   aws ec2 describe-vpc-endpoints --filters Name=tag:Name,Values=qhatu-$ENTORNO-* \
     --query 'VpcEndpoints[].[ServiceName,State,PrivateDnsEnabled]' --output table
   ```

3. **Arquitectura distinta**: imagen `arm64` con `arquitectura = "X86_64"` (o al revés) da `exec format error`. Construye con la plataforma que corresponde.
4. **Inicializador de bases** (`postgres:16-alpine` por la caché de ECR Public): la primera descarga crea el repositorio `qhatu-<entorno>-ecr-public/docker/library/postgres`; si falla, revisa que la regla de caché exista (`aws ecr describe-pull-through-cache-rules`).

## Secretos no encontrados

`ResourceInitializationError: unable to pull secrets or registry auth ... AccessDeniedException` o `ResourceNotFoundException`:

- **El secreto no existe o se borró**: revisa `terraform output secretos` y `aws secretsmanager list-secrets`.
- **Falta una clave dentro del JSON**: el `valueFrom` es `arn:...:secret:nombre-XXXX:CLAVE::`. Si cargaste un secreto de terceros con `put-secret-value` y olvidaste una clave (por ejemplo `CORREO_TOKEN`), la tarea no arranca. Vuelve a cargarlo con **todas** las claves (ver [Configuración](configuracion.md)).
- **Sin ruta a Secrets Manager**: en `demo` debe existir el endpoint `secretsmanager`.
- **KMS**: el rol de ejecución necesita `kms:Decrypt` sobre la llave del entorno (Terraform lo da). Si cambiaste la llave a mano, vuelve a hacer `apply`.

## Ya existe un secreto con ese nombre

`You can't create this secret because a secret with this name is already scheduled for deletion`: pasa al recrear `produccion` antes de 7 días. Bórralo de inmediato:

```bash
aws secretsmanager delete-secret --secret-id <nombre> --force-delete-without-recovery
```

## El healthcheck falla

Las tareas arrancan, pasan a `UNHEALTHY` y ECS las reemplaza en bucle:

- **El contenedor** verifica `GET http://127.0.0.1:<puerto>/salud` con `node` + `fetch`, igual que el `HEALTHCHECK` de la imagen (catalogo-mcp en 9200; el resto en 3000; svc-catalogo-worker revisa su latido en `/tmp/qhatu-worker-latido`, que debe renovarse cada menos de 2 min; las tareas programadas no tienen healthcheck). Si el proceso se cae al iniciar, el log lo dice (conexión a la base, variable faltante, contrato no encontrado...).
- **El balanceador** verifica `GET /salud` en el puerto del contenedor. Si el contenedor está sano pero el destino no, revisa el security group de la tarea: debe aceptar el puerto desde el security group del ALB (o del NLB).
- **Arranque lento** (migraciones largas): el periodo de gracia es de 60 s. Súbelo en `modulos/servicio-ecs` (`startPeriod` y `health_check_grace_period_seconds`).
- **`ENOENT ... contratos/eventos`** o fallas de `npm ci` al construir: la imagen se construyó con el contexto equivocado. El contexto debe ser la **raíz del monorepo**: `docker build -f servicios/<imagen>/Dockerfile .` (así lo hacen el script y el pipeline).
- **`EROFS: read-only file system`**: la raíz es de solo lectura (10.2). El servicio solo puede escribir en `/tmp`.

## `password authentication failed` o `database does not exist`

No se ejecutó el [paso 6](primer-despliegue.md#paso-6-crear-los-usuarios-y-las-bases) (inicializador de bases), o se ejecutó en la otra instancia. Ejecútalo y revisa su log. Si recreaste una base, vuelve a correrlo: es idempotente y actualiza las claves.

`no pg_hba.conf entry ... no encryption`: la conexión debe ir cifrada (`rds.force_ssl = 1`); la `DATABASE_URL` generada ya incluye `sslmode=no-verify`.

## Bedrock: `AccessDeniedException` o `ValidationException`

- **`You don't have access to the model`**: el modelo no está habilitado en la cuenta. Haz la primera invocación desde la consola (Playground) con tu usuario administrador ([Habilitar Bedrock](bedrock.md#1-acceso-a-los-modelos)).
- **`not authorized to perform: bedrock:InvokeModel on resource ...`**: el ID de `BEDROCK_MODELO_ID` no coincide con el autorizado. Cámbialo **en tfvars** (no en la consola de ECS) y haz `apply`: Terraform ajusta la política al nuevo ID.
- **`Invocation of model ID ... with on-demand throughput isn't supported`**: el modelo no está en la región; usa el ID del **perfil de inferencia** (`aws bedrock list-inference-profiles --region sa-east-1`).
- **Timeout al llamar a Bedrock en demo**: falta el endpoint `bedrock-runtime` o su security group.
- Mientras lo resuelves, `modelo_lenguaje = "simulado"`.

## CORS en el navegador

`blocked by CORS policy` al llamar a la API desde la PWA:

- El origen debe estar en la lista de la HTTP API: las URLs de CloudFront de la PWA y del back-office y `http://localhost:5173`/`5174`. Si usas otro dominio u otro puerto, agrégalo en `urls_locales` (módulo plataforma) y haz `apply`.
- Las cabeceras permitidas son `authorization`, `content-type`, `idempotency-key`, `x-correlation-id` y `x-usuario-id`. Si la web envía otra, agrégala en `modulos/api-http`.
- Un `5xx` del servicio también aparece como error de CORS en el navegador: revisa el log del servicio.

## `401` en todas las rutas

- En `staging`/`produccion` se exige el JWT de Cognito: `Authorization: Bearer <IdToken>`. La PWA actual todavía envía `X-Usuario-Id` (eso solo funciona en `demo`, con `exigir_jwt = false`).
- El token vence a los 60 minutos: pide otro.
- `aud` debe ser uno de los clientes del user pool: usa el **IdToken** de un cliente de este entorno (no el de otro entorno).

## `410 Gone` al enviar por WebSocket

svc-tiempo-real recibe `410 GoneException` al llamar a `POST @connections/{connectionId}` cuando la conexión ya se cerró (el vendedor cerró la pestaña, perdió la red o pasaron 2 h). **Es normal**: el servicio borra esa conexión de Redis (`ws:conexion:*`). Si aparece para todas las conexiones:

- `APIGW_ENDPOINT_CONEXIONES` debe ser `https://<id>.execute-api.sa-east-1.amazonaws.com/<entorno>` (con el stage). Con otro stage o región, todas devuelven 410 o 403.
- `403 Forbidden`: el rol de la tarea no tiene `execute-api:ManageConnections` sobre esa API (Terraform lo da; no edites el rol a mano).
- **Timeout** en lugar de 410: svc-tiempo-real no tiene salida a Internet. En `produccion`/`staging` sale por el NAT; en `demo` corre en la subred pública con IP pública. La API `@connections` no se alcanza por un endpoint de VPC.

## La conexión WebSocket se rechaza al abrir

- Falta `?token=<JWT>` o el token venció: svc-tiempo-real responde `401` en `$connect` y la WebSocket API cierra la conexión.
- `500` en `$connect`: la integración no llega al NLB. Revisa que svc-tiempo-real tenga destinos `healthy` en el grupo del NLB y los logs de acceso (`/qhatu/qhatu-<entorno>/api-websocket`, campo `integracion`).
- svc-tiempo-real valida el token contra las claves públicas de Cognito (JWKS en Internet): necesita salida a Internet (NAT o IP pública en demo).

## La búsqueda devuelve vacío

El índice de OpenSearch empieza vacío y se llena al consumir `ProductoActualizado`. Para reconstruirlo desde el catálogo, llama a la ruta interna de svc-busqueda desde dentro de la VPC (con ECS Exec; habilitado en demo y staging, requiere el [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html)):

```bash
TAREA=$(aws ecs list-tasks --cluster qhatu-$ENTORNO --service-name svc-busqueda --query 'taskArns[0]' --output text)
aws ecs execute-command --cluster qhatu-$ENTORNO --task "$TAREA" --container svc-busqueda --interactive \
  --command "node -e \"fetch('http://127.0.0.1:3000/v1/interno/reconstruccion',{method:'POST',headers:{'X-Rol':'admin-catalogo'}}).then(r=>r.text()).then(console.log)\""
```

Si svc-busqueda está en modo degradado (OpenSearch caído), la alarma `qhatu-<entorno>-opensearch-rojo` lo indica.

## CodeDeploy revierte o no avanza

- **Revierte por alarma**: mira cuál saltó (`qhatu-<entorno>-<servicio>-5xx` o `-p95-green`) y los logs de la versión nueva. Es el comportamiento esperado ante una versión defectuosa (ESC-CAT-02).
- **Se queda en "Installing"**: las tareas green no pasan el healthcheck; ver [Healthcheck](#el-healthcheck-falla).
- **`The ECS service cannot be updated due to an unexpected error`** al usar `aws ecs update-service` en un servicio con CodeDeploy: esos servicios solo se despliegan con CodeDeploy (pipeline).
- **`Deployment group's ECS service must be configured for a CODE_DEPLOY deployment controller`**: cambiaste `blue_green` en un entorno ya creado. El tipo de despliegue no se puede cambiar en un servicio existente: `terraform apply -replace='module.qhatu.module.servicio["svc-x"].aws_ecs_service.servicio[0]'`.

## Terraform

- **`Error acquiring the state lock`**: otra persona (o un proceso cortado) tiene el bloqueo. Si estás seguro de que nadie está aplicando: `terraform force-unlock <ID>`.
- **`Backend configuration changed`**: `terraform init -reconfigure -backend-config=../backend.hcl`.
- **Cambios de variables que no llegan a las tareas**: los servicios ignoran las revisiones nuevas que crea Terraform hasta el siguiente despliegue (ver [Configuración](configuracion.md#dónde-se-define-cada-cosa)).

[⬅️ Destruir todo](destruir.md) | [Índice](README.md)
