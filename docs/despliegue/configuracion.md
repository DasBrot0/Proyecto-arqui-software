# 4. Configuración

[⬅️ Primer despliegue](primer-despliegue.md) | [Índice](README.md) | [Siguiente: Habilitar Bedrock ➡️](bedrock.md)

Cada tarea de ECS recibe su configuración de dos formas:

- **Variables de entorno** (`environment` de la definición de tarea): valores no secretos. Los calcula Terraform (URLs internas, nombres de buckets) o vienen de `terraform.tfvars`.
- **Secretos** (`secrets` con `valueFrom`): el rol de ejecución de ECS los lee de **AWS Secrets Manager** al arrancar la tarea y los entrega como variables. Nunca están en la imagen ni en el repositorio (10.2, Seguridad en contenedores).

Además, Terraform publica en **SSM Parameter Store** (`/qhatu/<entorno>/despliegue/*`) un manifiesto que usa el pipeline para saber qué desplegar. Los servicios no leen SSM.

## Dónde se define cada cosa

| Origen | Dónde | Cómo se cambia |
|---|---|---|
| tfvars | `infra/terraform/entornos/<entorno>/terraform.tfvars` (bloque `funciones`, `servicios`, ...) | Editar y `terraform apply`; luego desplegar el servicio (ver nota) |
| Terraform | `infra/terraform/modulos/plataforma/servicios.tf` (calculado: URLs, buckets, endpoints) | Cambia solo si cambia la infraestructura |
| Secrets Manager (generado) | `qhatu-<entorno>/app/*` y `qhatu-<entorno>-<instancia>/bd/<base>` | Lo genera Terraform; para rotarlo, `terraform apply -replace=...` del `random_password` |
| Secrets Manager (terceros) | `qhatu-<entorno>/terceros/*` | `aws secretsmanager put-secret-value` (Terraform no lo sobrescribe) |

> **Nota:** las definiciones de tarea nuevas que crea Terraform no reemplazan a la que está corriendo: los servicios toman la revisión más reciente en el siguiente despliegue del [pipeline](cicd.md) (que parte siempre de la última revisión). En `demo` también puedes forzarlo con `aws ecs update-service --cluster qhatu-demo --service <servicio> --task-definition qhatu-demo-<servicio> --force-new-deployment`.

## Variables comunes a todas las tareas

| Variable | Valor | Origen |
|---|---|---|
| `PORT` | `3000` (`9200` en catalogo-mcp, `9100` en el ambassador) | Terraform |
| `NODE_ENV` | `production` | Terraform |
| `AWS_REGION` | `sa-east-1` | Terraform (región del proveedor) |
| `CONTRATOS_DIR` | `/app/contratos/eventos` (los Dockerfiles copian ahí `contratos/eventos` y ya fijan este valor) | Terraform (redundante con la imagen) |
| `ENTORNO` | `demo`, `staging` o `produccion` | tfvars (`entorno`) |

## Por servicio

Las URLs internas apuntan al **ALB interno**, que tiene un listener por servicio: `http://<alb>:8001` (pedidos), `:8002` (vendedores), `:8003` (catálogo), `:8004` (búsqueda), `:8005` (logística), `:8006` (pagos), `:8007` (asistente) y `:8008` (catalogo-mcp). Los puertos `9001`-`9008` son los listeners de prueba del blue/green.

### svc-pedidos

| Variable | Valor | Origen |
|---|---|---|
| `CATALOGO_URL`, `LOGISTICA_URL`, `PAGOS_URL` | URL del listener de cada servicio | Terraform |
| `DISTRITO_ORIGEN` | `Lima` | Terraform |
| `TARIFA_RESPALDO_POR_DEFECTO` | `15.00` | Terraform |
| `DATABASE_URL` | Base `pedidos`, usuario `pedidos` | Secrets Manager (generado): `…-compartida/bd/pedidos`, clave `DATABASE_URL` |
| `RABBITMQ_URL` | `amqps://qhatu:…@…:5671` | Secrets Manager (generado): `…/app/compartido` |
| `REDIS_URL` | `rediss://:…@…:6379` | Secrets Manager (generado): `…/app/compartido` |

### svc-notificaciones (worker) + notificaciones-ambassador (sidecar)

| Contenedor | Variable | Valor | Origen |
|---|---|---|---|
| worker | `PEDIDOS_URL` | Listener de svc-pedidos | Terraform |
| worker | `AMBASSADOR_URL` | `http://localhost:9100` (misma tarea) | Terraform |
| worker | `DATABASE_URL` | Base `pedidos` (esquema `notificaciones`) | Secrets Manager (generado) |
| worker | `RABBITMQ_URL` | | Secrets Manager (generado) |
| ambassador | `WHATSAPP_MODO`, `CORREO_MODO` | `simulado` o `real` | tfvars (`funciones.whatsapp_modo`, `funciones.correo_modo`) |
| ambassador | `SES_REMITENTE` | `notificaciones@qhatu.pe` | Terraform |
| ambassador | `WHATSAPP_API_URL`, `WHATSAPP_TOKEN`, `CORREO_API_URL`, `CORREO_TOKEN` | `pendiente` hasta cargar los reales | Secrets Manager (terceros): `…/terceros/mensajeria` |

El worker **no** recibe las credenciales de mensajería: solo el ambassador (patrón Ambassador, 8.1). El worker arranca cuando el ambassador está `HEALTHY` (`dependsOn`).

### svc-vendedores

| Variable | Valor | Origen |
|---|---|---|
| `DIAS_PERIODO_RECLAMO` | `7` | Terraform |
| `S3_BUCKET` | Bucket de evidencias | Terraform |
| `DATABASE_URL` | Base `vendedores` | Secrets Manager (generado) |
| `RABBITMQ_URL`, `REDIS_URL` | | Secrets Manager (generado) |
| `CLAVE_MAESTRA_DOCUMENTOS` | 48 caracteres aleatorios | Secrets Manager (generado): `…/app/vendedores` |

### svc-catalogo y svc-catalogo-worker (misma imagen)

| Variable | Valor | Origen |
|---|---|---|
| `CARGAS_DIRECTORIO` | `/tmp/qhatu-cargas` (volumen efímero; la raíz es de solo lectura) | Terraform |
| `S3_BUCKET`, `S3_BUCKET_IMAGENES` | Buckets de cargas e imágenes | Terraform |
| `PORCENTAJE_FALLAS` | `0` | Terraform |
| `DATABASE_URL` | Base `catalogo` | Secrets Manager (generado) |
| `RABBITMQ_URL`, `REDIS_URL` | | Secrets Manager (generado) |

El worker usa el comando `node dist/worker.js`.

### svc-busqueda

| Variable | Valor | Origen |
|---|---|---|
| `OPENSEARCH_URL` | `https://vpc-qhatu-<entorno>-….es.amazonaws.com` | Terraform |
| `CATALOGO_URL` | Listener de svc-catalogo | Terraform |
| `GENERADOR_EMBEDDINGS` | `simulado` o `bedrock` | tfvars (`funciones.generador_embeddings`) |
| `BEDROCK_EMBEDDINGS_MODELO_ID` | `amazon.titan-embed-text-v2:0` | tfvars (`funciones.bedrock_embeddings_modelo_id`) |
| `RABBITMQ_URL` | | Secrets Manager (generado) |

### svc-logistica y logistica-importador (misma imagen)

| Variable | Valor | Origen |
|---|---|---|
| `S3_BUCKET` | Bucket de archivos de couriers | Terraform |
| `SECRETO_COURIERS` | Nombre del secreto `…/terceros/logistica-couriers` | Terraform |
| `IMPORTADOR_DIRECTORIO` (solo importador) | `/tmp/archivos-couriers` | Terraform |
| `DATABASE_URL` | Base `logistica` | Secrets Manager (generado) |
| `RABBITMQ_URL` | | Secrets Manager (generado) |
| `CLAVE_MAESTRA_DATOS` | 48 caracteres aleatorios | Secrets Manager (generado): `…/app/logistica` |
| `SECRETOS_WEBHOOK_COURIERS` | `courier-rapido=<hmac>,courier-andino=<hmac>` | Secrets Manager (generado): `…/app/logistica` |

El importador corre a diario a las 05:00 (hora de Lima) con EventBridge Scheduler (`node dist/importador.js`). Las credenciales SFTP van en `…/terceros/logistica-couriers` (el rol de la tarea puede leerlo).

### svc-pagos y pagos-procesos (misma imagen)

| Variable | Valor | Origen |
|---|---|---|
| `PASARELA_ADAPTADOR` | `simulada` o `mercadopago` | tfvars (`funciones.pasarela_adaptador`) |
| `PASARELA_SIMULADA_RESULTADO` | `aprobado` | Terraform |
| `PASARELA_SIMULADA_WEBHOOK_URL` | `http://127.0.0.1:3000/v1/webhooks/pasarela` | Terraform |
| `DIAS_PERIODO_RECLAMO`, `TASA_COMISION_POR_DEFECTO` | `7`, `0.10` | Terraform |
| `SECRETO_PASARELA` | Nombre del secreto `…/terceros/pagos-pasarela` | Terraform |
| `DATABASE_URL` | Base `pagos` (instancia propia en staging/produccion) | Secrets Manager (generado) |
| `RABBITMQ_URL` | | Secrets Manager (generado) |
| `PASARELA_SECRETO_WEBHOOK` | HMAC aleatorio | Secrets Manager (generado): `…/app/pagos-webhook` |
| `MERCADOPAGO_ACCESS_TOKEN` | `pendiente` | Secrets Manager (terceros): `…/terceros/pagos-pasarela` |

Procesos programados (hora de Lima): liberación cada hora, conciliación diaria a las 03:00, liquidación los lunes a las 02:00 y facturación los lunes a las 02:30.

### svc-asistente

| Variable | Valor | Origen |
|---|---|---|
| `MODELO_LENGUAJE` | `simulado` (demo) o `bedrock` | tfvars (`funciones.modelo_lenguaje`) |
| `BEDROCK_MODELO_ID` | `anthropic.claude-opus-5-5` o un perfil de inferencia | tfvars (`funciones.bedrock_modelo_id`) |
| `ASISTENTE_HABILITADO` | `true` (`false` en el Cyber Wow: responde 503) | tfvars (`funciones.asistente_habilitado`) |
| `CATALOGO_MCP_URL` | `http://<alb>:8008/mcp` | Terraform |
| `CATALOGO_URL` | Listener de svc-catalogo | Terraform |
| `REDIS_URL` | | Secrets Manager (generado) |

### catalogo-mcp

| Variable | Valor | Origen |
|---|---|---|
| `PORT` | `9200` | Terraform |
| `BUSQUEDA_URL`, `CATALOGO_URL` | Listeners de svc-busqueda y svc-catalogo | Terraform |

Solo es alcanzable dentro de la VPC (listener `:8008` del ALB interno); no está publicado en el API Gateway.

### svc-tiempo-real

| Variable | Valor | Origen |
|---|---|---|
| `CANAL_TIEMPO_REAL` | `apigateway` | Terraform |
| `APIGW_ENDPOINT_CONEXIONES` | `https://<id>.execute-api.sa-east-1.amazonaws.com/<entorno>` | Terraform |
| `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID` | User pool y cliente web | Terraform |
| `REDIS_URL`, `RABBITMQ_URL` | | Secrets Manager (generado) |

Integración con la WebSocket API (por el NLB interno):

| Ruta | Petición a svc-tiempo-real |
|---|---|
| `$connect` | `POST /v1/conexiones?token=<JWT>`, cabecera `X-Connection-Id` |
| `$disconnect` | `DELETE /v1/conexiones/{connectionId}`, cabecera `X-Connection-Id` |
| `ping` (`{"accion":"ping"}`) | `POST /v1/conexiones/{connectionId}/ping`, cabecera `X-Connection-Id` |

## Permisos de cada rol de tarea (mínimo privilegio)

| Servicio | Permisos |
|---|---|
| svc-vendedores | `s3:GetObject/PutObject` en el bucket de evidencias |
| svc-catalogo, svc-catalogo-worker | Lectura y escritura en los buckets de cargas e imágenes |
| svc-busqueda | `bedrock:InvokeModel` solo sobre Titan Embeddings; `es:ESHttp*` sobre su dominio |
| svc-logistica, logistica-importador | Bucket de couriers; leer el secreto de couriers |
| svc-pagos, pagos-procesos | Leer el secreto de la pasarela |
| svc-asistente | `bedrock:InvokeModel` solo sobre su modelo (y su perfil de inferencia) |
| svc-tiempo-real | `execute-api:ManageConnections` solo sobre su WebSocket API |
| Los demás | Ninguno (rol vacío) |

El rol de **ejecución** (compartido) es distinto: baja las imágenes de ECR, escribe los logs y lee los secretos listados en `secrets`.

## Cambiar el tamaño o la cantidad de tareas

En `terraform.tfvars`, bloque `servicios`:

```hcl
"svc-busqueda" = { cpu = 1024, memoria = 2048, min = 2, max = 12 }
```

`terraform apply` actualiza el autoescalado (mínimo y máximo) de inmediato; la CPU y la memoria nuevas se aplican en el siguiente despliegue.

[⬅️ Primer despliegue](primer-despliegue.md) | [Índice](README.md) | [Siguiente: Habilitar Bedrock ➡️](bedrock.md)
