# Infraestructura como código (Terraform)

Infraestructura completa de Qhatu en AWS, región `sa-east-1`, según la vista de despliegue de la sección 10.4 del informe (ADR-CAT-08). Tres entornos con el mismo código: **`produccion`**, **`staging`** y **`demo`**.

**Guía paso a paso (despliegue, costos, verificación y cómo destruir todo): [docs/despliegue](../../docs/despliegue/README.md).**

## Estructura

```
infra/terraform/
├── bootstrap/                 # una vez por cuenta: bucket del estado, OIDC de GitHub, rol de logs de
│                              # API Gateway, rol vinculado de OpenSearch y presupuesto (estado local)
├── entornos/
│   ├── backend.hcl.example    # nombre del bucket del estado (copiar como backend.hcl)
│   ├── produccion/            # main.tf, variables.tf, outputs.tf, versions.tf y backend.tf son
│   ├── staging/               # IDÉNTICOS en los tres; solo cambian terraform.tfvars y la key del estado
│   └── demo/                  # tests/plan.tftest.hcl: plan completo con proveedores simulados
├── modulos/
│   ├── plataforma/            # compone todo; servicios.tf = tabla de asignación de 10.4
│   ├── servicio-ecs/          # unidad genérica de Fargate (servicio o tarea programada)
│   ├── red/                   # VPC, subredes pública/privada/aislada, NAT por zona, endpoints de VPC
│   ├── balanceo/              # ALB y NLB internos, VPC Link de la HTTP API y de la WebSocket API
│   ├── api-http/              # HTTP API con autorizador JWT de Cognito
│   ├── api-websocket/         # WebSocket API ($connect, $disconnect, ping) -> NLB -> svc-tiempo-real
│   ├── identidad/             # Cognito: user pool, grupos y clientes
│   ├── base-datos/            # RDS PostgreSQL + secreto por base lógica
│   ├── cache/                 # ElastiCache Redis
│   ├── mensajeria/            # Amazon MQ for RabbitMQ
│   ├── busqueda/              # OpenSearch
│   ├── almacenamiento/        # S3 + CloudFront (PWA, back-office, imágenes) y buckets de datos
│   ├── secretos/              # Secrets Manager (generados y de terceros)
│   ├── ecr/                   # un repositorio por imagen (inmutable, escaneo al subir)
│   ├── cluster-ecs/           # clúster, rol de ejecución y rol de CodeDeploy
│   ├── observabilidad/        # SNS y alarmas de plataforma
│   └── cicd/                  # rol de GitHub Actions por OIDC
├── scripts/publicar-imagenes.sh
└── .tflint.hcl
```

## Qué crea `produccion` (resumen)

| Capa | Recursos |
|---|---|
| Red | VPC con 2 zonas × (pública, privada, aislada); NAT por zona; endpoints `s3` (gateway), `ecr.api`, `ecr.dkr`, `logs`, `secretsmanager`, `bedrock-runtime`; Flow Logs |
| Entrada | CloudFront + S3 (PWA, back-office, imágenes); Cognito; HTTP API (JWT) → VPC Link → ALB interno (un listener por servicio, puertos 8001-8008, y otro de prueba 9001-9008); WebSocket API → VPC Link → NLB interno |
| Cómputo | ECS Fargate: 11 servicios (mínimo 1 tarea por zona en los que tienen balanceador) y 2 tareas programadas (EventBridge Scheduler); CodeDeploy blue/green con reversión por alarmas |
| Datos | RDS PostgreSQL Multi-AZ ×2 (compartida y pagos); ElastiCache Redis con réplica; Amazon MQ en clúster de 3 nodos; OpenSearch con 2 nodos de datos y 3 maestros |
| Seguridad | KMS; Secrets Manager; un security group por servicio y grupos de acceso por almacén; rol de tarea con mínimo privilegio por servicio; ECR inmutable con escaneo |
| Operación | CloudWatch Logs (30 días), alarmas de 5xx y p95 por servicio, compensación `FALLIDA`, RDS, OpenSearch y DLQ de tiempo real; SNS; manifiesto de despliegue en SSM |

`staging` tiene la misma topología con tamaños menores. `demo` usa 1 zona, sin NAT, instancias pequeñas, una instancia de cada almacén, 1 tarea por servicio (Fargate Spot), despliegue rolling y el modelo de lenguaje simulado.

## Uso rápido

Requiere Terraform >= 1.10 y el proveedor AWS 6.x.

```bash
# Una vez por cuenta
cd infra/terraform/bootstrap && cp terraform.tfvars.example terraform.tfvars   # editar
terraform init && terraform apply

# Por entorno
cp ../entornos/backend.hcl.example ../entornos/backend.hcl                    # editar el bucket
cd ../entornos/demo
terraform init -backend-config=../backend.hcl
terraform apply -target=module.qhatu.module.ecr                               # 1. repositorios
../../scripts/publicar-imagenes.sh demo                                       # 2. imágenes (necesita Docker)
terraform apply -target=module.qhatu.module.inicializador_bd                  # 3. red, datos y secretos
terraform output -json comando_inicializar_bd | jq -r '.[]'                   # 4. ejecutar el comando que imprime
terraform apply                                                               # 5. todo lo demás
terraform destroy                                                             # al terminar
```

Detalle de cada paso: [docs/despliegue/primer-despliegue.md](../../docs/despliegue/primer-despliegue.md).

## Validar sin AWS

```bash
cd infra/terraform/entornos/demo        # o staging / produccion
terraform fmt -check -recursive ../..
terraform init -backend=false
terraform validate
terraform test                          # plan completo con mock_provider: usa terraform.tfvars, no credenciales
tflint --init --config="$(pwd)/../../.tflint.hcl"
tflint --config="$(pwd)/../../.tflint.hcl"
```

## Decisiones de implementación

- **Un listener por servicio en el ALB interno**: CodeDeploy blue/green cambia la acción por defecto de un listener, no reglas por ruta; con un listener por servicio cada uno se despliega por separado sobre el mismo ALB. La HTTP API tiene una integración por servicio y `/mcp` vive en su propio listener (`:8008`), no publicado.
- **svc-tiempo-real con `ECSAllAtOnce`**: CodeDeploy no admite canary con NLB.
- **Imágenes por digest**: `imagenes.auto.tfvars.json` (lo escribe el script) o el pipeline, que registra revisiones nuevas de la definición de tarea. Los servicios ignoran en Terraform los cambios de `task_definition` (los despliega el pipeline/CodeDeploy).
- **Usuarios de base por módulo**: una tarea de ECS de una sola ejecución (`inicializador-bd-*`, imagen `postgres` por la caché de ECR Public) los crea dentro de la VPC; las tablas las crean las migraciones de cada servicio al arrancar.
- **Subredes en 2 zonas aun en `demo`**: el ALB y los grupos de subredes de RDS exigen 2 zonas; el cómputo y los datos de `demo` siguen en una sola.
