# 3. Primer despliegue

[⬅️ Cuenta y costos](cuenta-y-costos.md) | [Índice](README.md) | [Siguiente: Configuración ➡️](configuracion.md)

Esta página despliega un entorno desde cero. Los ejemplos usan **`demo`**; para otro entorno cambia `demo` por `staging` o `produccion` en los comandos.

Todos los comandos se ejecutan desde la **raíz del repositorio** en bash (Git Bash o WSL en Windows), con tu perfil de AWS activo:

```bash
export AWS_PROFILE=qhatu
export AWS_REGION=sa-east-1
export ENTORNO=demo
aws sts get-caller-identity   # comprueba la cuenta antes de crear nada
```

## Resumen

| Paso | Qué hace | Tiempo aprox. |
|---|---|---|
| 1. Bootstrap | Bucket del estado, OIDC de GitHub, roles de cuenta y presupuesto (una vez por cuenta) | 1 min |
| 2. Iniciar el entorno | `terraform init` con el estado en S3 | 1 min |
| 3. Repositorios ECR | `apply` solo del módulo `ecr` | 1 min |
| 4. Imágenes | Build y push de las 11 imágenes | 10-20 min |
| 5. Datos | `apply` de red, almacenes y secretos | 20-40 min |
| 6. Bases de datos | Tarea que crea un usuario y una base por módulo | 2 min |
| 7. Todo lo demás | `apply` completo: servicios, balanceadores, APIs, Cognito, CloudFront | 10-15 min |
| 8. Secretos de terceros | Solo si usas proveedores reales | - |
| 9. Frontend | Build de la PWA y del back-office y subida a S3 | 3 min |
| 10. Usuarios de prueba | Cognito | 2 min |

¿Por qué en varias fases? Las definiciones de tarea referencian cada imagen **por digest** (10.2), así que las imágenes deben existir antes de crear los servicios; y los servicios aplican sus migraciones al arrancar, así que las bases y sus usuarios deben existir antes.

## Paso 1. Bootstrap (una vez por cuenta)

```bash
cd infra/terraform/bootstrap
cp terraform.tfvars.example terraform.tfvars
# Edita terraform.tfvars:
#   nombre_bucket_estado = "qhatu-terraform-estado-<ID de tu cuenta>"   (único en todo S3)
#   correo_presupuesto   = "tu-correo@ejemplo.com"
#   crear_oidc_github / crear_rol_opensearch = false si la cuenta ya los tiene
terraform init
terraform apply
terraform output     # anota bucket_estado y oidc_github_arn
cd -
```

El bootstrap guarda su propio estado **en local** (`bootstrap/terraform.tfstate`): no lo borres; consérvalo en un lugar seguro (no en el repositorio). Si se pierde, los recursos se pueden importar, pero es más trabajo.

## Paso 2. Iniciar el entorno

```bash
cp infra/terraform/entornos/backend.hcl.example infra/terraform/entornos/backend.hcl
# Edita backend.hcl con el bucket del paso 1:  bucket = "qhatu-terraform-estado-123456789012"

cd infra/terraform/entornos/$ENTORNO
terraform init -backend-config=../backend.hcl
```

Revisa `terraform.tfvars` del entorno. Lo que normalmente cambias:

```hcl
correos_alertas    = ["equipo@ejemplo.com"]                     # alarmas de CloudWatch
repositorio_github = "organizacion/arqui262-grupo5-codigo"      # para CI/CD (opcional ahora)
oidc_github_arn    = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
```

Prueba la configuración sin tocar AWS:

```bash
terraform validate
terraform test          # plan completo con proveedores simulados (no usa credenciales)
```

## Paso 3. Repositorios de ECR

```bash
terraform apply -target=module.qhatu.module.ecr
```

Crea la llave KMS y un repositorio por imagen (`qhatu-demo/svc-pedidos`, ...) con etiquetas inmutables y escaneo al subir. Terraform avisará que `-target` es para casos excepcionales: aquí es intencional.

## Paso 4. Construir y publicar las imágenes

Con Docker abierto, desde la raíz del repositorio:

```bash
cd "$(git rev-parse --show-toplevel)"
infra/terraform/scripts/publicar-imagenes.sh $ENTORNO
```

El script construye cada imagen con `docker build -f servicios/<imagen>/Dockerfile` y la **raíz del monorepo** como contexto (los Dockerfiles usan el `package-lock.json` común y ya incluyen `contratos/eventos`), la sube con etiqueta = hash del commit y escribe el **digest** de cada una en `infra/terraform/entornos/$ENTORNO/imagenes.auto.tfvars.json`. Terraform lee ese archivo automáticamente.

- Para una sola imagen: `infra/terraform/scripts/publicar-imagenes.sh demo svc-pedidos`.
- Si tu máquina es ARM (Mac M1/M2/M3), el script construye para `linux/amd64` por defecto (más lento por emulación). Alternativa: `PLATAFORMA=linux/arm64` y `arquitectura = "ARM64"` en `terraform.tfvars`.
- Después del primer despliegue, las imágenes se publican con [CI/CD](cicd.md).

## Paso 5. Red, almacenes y secretos

```bash
cd infra/terraform/entornos/$ENTORNO
terraform apply -target=module.qhatu.module.inicializador_bd
```

Esto crea, por dependencia, la VPC, RDS, ElastiCache, Amazon MQ, OpenSearch, los secretos, el clúster ECS y la tarea que inicializa las bases. Es el paso más lento: OpenSearch y Amazon MQ tardan 15-25 minutos cada uno (más en `produccion`, con clúster y Multi-AZ).

## Paso 6. Crear los usuarios y las bases

Cada módulo tiene su base y su usuario (ADR-GLO-04). La tarea `inicializador-bd-<instancia>` los crea con el usuario maestro de RDS (cuya contraseña está en Secrets Manager, gestionada por RDS). Es idempotente: se puede ejecutar varias veces.

```bash
terraform output -json comando_inicializar_bd | jq -r '.[]'
# Copia y ejecuta cada comando que aparece (en demo hay uno; en staging/produccion, dos)
```

Mira el resultado en los logs (espera 1-2 minutos):

```bash
aws logs tail /qhatu/qhatu-$ENTORNO/inicializador-bd-compartida --since 10m
# Debe mostrar "Base pedidos lista", "Base vendedores lista", ...
```

**Migraciones:** las tablas no se crean aquí. Cada servicio aplica sus archivos de `migraciones/` al arrancar, en orden y una sola vez (tabla `migracion_aplicada`, con bloqueo para que dos tareas no apliquen la misma). Los datos de demostración del catálogo (`002_datos_demo.sql`) también se cargan así. Para volver a aplicar migraciones nuevas basta con desplegar una versión nueva del servicio.

## Paso 7. Todo lo demás

```bash
terraform apply
```

Crea los servicios ECS, el ALB y el NLB, las APIs de API Gateway, Cognito, CloudFront, CodeDeploy (en staging/produccion), las programaciones de EventBridge Scheduler y las alarmas. Al final imprime las URLs:

```bash
terraform output url_web
terraform output url_api
terraform output url_websocket
terraform output despliegue      # codedeploy / rolling / programada por unidad
```

Comprueba que los servicios llegan a estado estable:

```bash
aws ecs describe-services --cluster qhatu-$ENTORNO \
  --services svc-pedidos svc-catalogo svc-pagos svc-busqueda svc-vendedores svc-logistica \
             svc-notificaciones svc-catalogo-worker svc-asistente catalogo-mcp svc-tiempo-real \
  --query 'services[].[serviceName,runningCount,desiredCount]' --output table
```

> Si `apply` falla a mitad de camino (cuota, error temporal), vuelve a ejecutar `terraform apply`: retoma desde donde quedó.

## Paso 8. Secretos

Terraform genera solo los secretos internos (URLs de RabbitMQ y Redis con credenciales, claves maestras de cifrado, secretos HMAC de webhooks y usuarios de cada base). Los de **terceros** se crean con el valor `pendiente` y Terraform no los vuelve a tocar: los cargas tú cuando uses un proveedor real.

```bash
terraform output secretos   # nombres de los secretos

# Ejemplo: credenciales reales de WhatsApp y correo (lo lee solo notificaciones-ambassador)
aws secretsmanager put-secret-value \
  --secret-id qhatu-$ENTORNO/terceros/mensajeria \
  --secret-string '{"WHATSAPP_API_URL":"https://graph.facebook.com/v20.0/<id>/messages","WHATSAPP_TOKEN":"<token>","CORREO_API_URL":"<url>","CORREO_TOKEN":"<token>"}'

# Ejemplo: token de Mercado Pago (y luego pasarela_adaptador = "mercadopago" en tfvars)
aws secretsmanager put-secret-value \
  --secret-id qhatu-$ENTORNO/terceros/pagos-pasarela \
  --secret-string '{"MERCADOPAGO_ACCESS_TOKEN":"<token>"}'
```

Las tareas leen los secretos **al arrancar**: después de cambiarlos, reinicia el servicio:

```bash
aws ecs update-service --cluster qhatu-$ENTORNO --service svc-notificaciones --force-new-deployment
```

(En servicios con CodeDeploy, `--force-new-deployment` no está permitido: detén las tareas con `aws ecs stop-task` y ECS lanza otras con el secreto nuevo, o despliega con el [pipeline](cicd.md).)

En `demo` y en los servicios simulados no hace falta cargar nada. La tabla completa de variables y secretos está en [Configuración](configuracion.md).

## Paso 9. Publicar la PWA y el back-office

```bash
cd "$(git rev-parse --show-toplevel)"
TF="terraform -chdir=infra/terraform/entornos/$ENTORNO"
export VITE_API_URL=$($TF output -raw url_api)
export VITE_WS_URL=$($TF output -raw url_websocket)

npm ci
npm run build -w @qhatu/web-qhatu
npm run build -w @qhatu/backoffice

WEB=$($TF output -json buckets | jq -r .web)
BO=$($TF output -json buckets | jq -r .backoffice)
aws s3 sync frontend/web-qhatu/dist "s3://$WEB" --delete
aws s3 sync frontend/backoffice/dist "s3://$BO" --delete

# Invalida la caché de CloudFront para ver la versión nueva
aws cloudfront create-invalidation --distribution-id $($TF output -json distribuciones | jq -r .web) --paths "/*"
aws cloudfront create-invalidation --distribution-id $($TF output -json distribuciones | jq -r .backoffice) --paths "/*"

$TF output url_web   # ábrela en el navegador
```

Las imágenes de producto se sirven desde la misma distribución en `/imagenes/*` (bucket `qhatu-<entorno>-imagenes-<cuenta>`, objetos con prefijo `imagenes/`).

## Paso 10. Usuarios de prueba en Cognito

```bash
POOL=$(terraform -chdir=infra/terraform/entornos/$ENTORNO output -json cognito | jq -r .user_pool_id)

crear_usuario() {   # crear_usuario <correo> <grupo>
  aws cognito-idp admin-create-user --user-pool-id "$POOL" --username "$1" \
    --user-attributes Name=email,Value="$1" Name=email_verified,Value=true Name=custom:rol,Value="$2" \
    --message-action SUPPRESS
  aws cognito-idp admin-set-user-password --user-pool-id "$POOL" --username "$1" \
    --password 'Qhatu-Demo-2026' --permanent
  aws cognito-idp admin-add-user-to-group --user-pool-id "$POOL" --username "$1" --group-name "$2"
}

crear_usuario comprador@qhatu.test comprador
crear_usuario vendedor@qhatu.test vendedor
crear_usuario catalogo@qhatu.test admin-catalogo
crear_usuario analista@qhatu.test analista
crear_usuario coordinador@qhatu.test coordinador
```

Grupos disponibles: `comprador`, `vendedor`, `admin-catalogo`, `analista`, `coordinador`, `finanzas`, `operaciones`. El atributo `custom:rol` es el que el API Gateway envía a los servicios en `X-Rol`.

Para obtener un token (lo usa la [verificación](verificacion.md)); `USER_PASSWORD_AUTH` está habilitado en `demo` y `staging`, no en `produccion`:

```bash
CLIENTE=$(terraform -chdir=infra/terraform/entornos/$ENTORNO output -json cognito | jq -r .clientes.web)
TOKEN=$(aws cognito-idp initiate-auth --client-id "$CLIENTE" --auth-flow USER_PASSWORD_AUTH \
  --auth-parameters USERNAME=comprador@qhatu.test,PASSWORD='Qhatu-Demo-2026' \
  --query AuthenticationResult.IdToken --output text)
```

Usa el **IdToken** (no el AccessToken): es el que trae `custom:rol`.

> **En `demo`, la PWA todavía no inicia sesión con Cognito**: envía el usuario en `X-Usuario-Id`, como en local. Por eso `demo` tiene `exigir_jwt = false` y el API Gateway deja pasar esa cabecera. En `staging` y `produccion` el JWT es obligatorio y el API Gateway **sobrescribe** `X-Usuario-Id` con el `sub` del token.

## Siguiente

- Verifica el despliegue: [Verificación](verificacion.md).
- Configura el pipeline para no repetir los pasos 4, 7 y 9 a mano: [CI/CD](cicd.md).
- Al terminar: [Destruir todo](destruir.md).

[⬅️ Cuenta y costos](cuenta-y-costos.md) | [Índice](README.md) | [Siguiente: Configuración ➡️](configuracion.md)
