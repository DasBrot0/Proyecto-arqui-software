# 6. CI/CD con GitHub Actions

[⬅️ Habilitar Bedrock](bedrock.md) | [Índice](README.md) | [Siguiente: Verificación ➡️](verificacion.md)

El workflow `.github/workflows/despliegue.yml` construye, escanea, publica y despliega. Se dispara **a mano** (Actions → *Despliegue* → *Run workflow*) eligiendo el entorno.

## Qué hace

| Job | Acceso a AWS | Qué hace |
|---|---|---|
| `planificar` | No | Decide qué imágenes construir (todas o las que indiques) |
| `construir` (una por imagen, en paralelo) | No | `docker build -f servicios/<imagen>/Dockerfile .` (contexto = raíz del monorepo), escanea con **Trivy** (falla con CRITICAL/HIGH que tengan parche; excepciones en `.trivyignore`) |
| `desplegar` | Sí, por **OIDC** | Sube a ECR con etiqueta = hash del commit, registra la definición de tarea con la imagen **por digest** y despliega; publica la PWA y el back-office |

Cómo despliega cada unidad (lo lee del manifiesto en SSM que crea Terraform):

| Unidad | `demo` | `staging` / `produccion` |
|---|---|---|
| Servicios con ALB (pedidos, vendedores, catálogo, búsqueda, logística, pagos, asistente, catalogo-mcp) | Rolling de ECS | **CodeDeploy blue/green**: 10% a green por 5 min, luego 100%; blue sigue 15 min. Si la alarma de 5xx (> 1%) o de p95 salta, vuelve a blue |
| svc-tiempo-real (NLB) | Rolling | CodeDeploy blue/green **todo de una vez** (`ECSAllAtOnce`; CodeDeploy no admite canary con NLB) |
| Workers (svc-notificaciones + ambassador, svc-catalogo-worker) | Rolling | Rolling (sin balanceador no hay blue/green) |
| Tareas programadas (pagos-procesos, logistica-importador) | Toman la nueva revisión en su próxima ejecución | Igual |

## Configuración (una vez)

### 1. Proveedor OIDC y rol en AWS

El proveedor OIDC de GitHub lo crea `bootstrap/` (salida `oidc_github_arn`). El rol de cada entorno lo crea Terraform si defines estas variables en el `terraform.tfvars` del entorno:

```hcl
repositorio_github = "organizacion/arqui262-grupo5-codigo"
oidc_github_arn    = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
```

```bash
terraform apply
terraform output rol_github_actions   # arn:aws:iam::...:role/qhatu-demo-github-actions
```

El rol **solo** lo puede asumir un job de ese repositorio que corra en el *GitHub Environment* con el mismo nombre del entorno (condición `sub = repo:<org>/<repo>:environment:<entorno>`). No hay llaves de acceso guardadas en GitHub. Sus permisos: subir a los repositorios ECR del entorno, registrar definiciones de tarea, actualizar servicios del clúster, crear despliegues de CodeDeploy, publicar en los buckets del frontend, invalidar CloudFront y leer el manifiesto en SSM.

### 2. Environments y secretos en GitHub

En el repositorio: **Settings → Environments → New environment**, uno por entorno (`demo`, `staging`, `produccion`).

| Environment | Secreto | Valor | Protección |
|---|---|---|---|
| `demo` | `AWS_ROL_DESPLIEGUE` | Salida `rol_github_actions` de demo | Ninguna |
| `staging` | `AWS_ROL_DESPLIEGUE` | Salida de staging | Opcional: solo rama `main` |
| `produccion` | `AWS_ROL_DESPLIEGUE` | Salida de produccion | **Required reviewers** (1-2 personas del equipo) y rama `main` |

Opcional: variable de Environment `AWS_REGION` (por defecto `sa-east-1`).

Con *Required reviewers*, el job `desplegar` de produccion queda en espera hasta que un revisor lo aprueba (**aprobación manual**). Los builds y escaneos ya terminaron antes de pedir la aprobación.

## Ejecutar un despliegue

1. Actions → **Despliegue** → **Run workflow**.
2. Entradas:
   - **entorno**: `demo`, `staging` o `produccion`.
   - **imagenes**: vacío para todas, o por ejemplo `svc-pedidos,svc-pagos`.
   - **frontend**: publicar también la PWA y el back-office.
   - **plataforma**: `linux/amd64` (o `linux/arm64` si pusiste `arquitectura = "ARM64"`).
3. En produccion, aprueba el despliegue cuando GitHub lo pida.

Desde la terminal, con la CLI de GitHub:

```bash
gh workflow run despliegue.yml -f entorno=demo -f imagenes=svc-catalogo -f frontend=false
gh run watch
```

## Infraestructura en el pipeline

10.4 prevé `fmt`, `validate`, `tflint` y `plan` en cada PR, y `apply` al fusionar. Este workflow cubre las aplicaciones; Terraform se aplica a mano con las instrucciones de [Primer despliegue](primer-despliegue.md) porque el proyecto no se mantiene desplegado. Para revisar la infraestructura sin AWS:

```bash
cd infra/terraform/entornos/demo
terraform fmt -check -recursive ../..
terraform init -backend=false && terraform validate && terraform test
tflint --init --config="$(pwd)/../../.tflint.hcl" && tflint --config="$(pwd)/../../.tflint.hcl"
```

## Si un despliegue falla

- **Trivy falla**: actualiza la dependencia o la imagen base, o agrega una excepción justificada en `.trivyignore`.
- **CodeDeploy revirtió**: el tráfico ya volvió a blue (la versión anterior sigue sirviendo). Revisa la alarma y los logs en CloudWatch (`/qhatu/qhatu-<entorno>/<servicio>`).
- **Rolling no se estabiliza**: el *circuit breaker* de ECS revierte a la revisión anterior. Revisa `aws ecs describe-services ... --query 'services[0].events[:10]'`.

Más casos en [Problemas comunes](problemas-comunes.md).

[⬅️ Habilitar Bedrock](bedrock.md) | [Índice](README.md) | [Siguiente: Verificación ➡️](verificacion.md)
