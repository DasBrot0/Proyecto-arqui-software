# 1. Prerrequisitos

[⬅️ Índice](README.md) | [Siguiente: Cuenta y costos ➡️](cuenta-y-costos.md)

## Cuenta de AWS

1. Crea una cuenta en <https://aws.amazon.com> (necesitas una tarjeta, aunque uses créditos).
2. Al registrarte, AWS te pide elegir un **plan**:

| | Plan gratuito (*Free plan*) | Plan de pago (*Paid plan*) |
|---|---|---|
| Créditos | 100 USD al registrarte + hasta 100 USD más por completar actividades | Los mismos créditos (si vienes del plan gratuito, se conservan) |
| Duración | 6 meses o hasta agotar los créditos; después la cuenta se cierra si no cambias de plan | Sin límite |
| Cobros | Nunca te cobra más allá de los créditos | Lo que pase de los créditos se cobra a la tarjeta |
| Restricciones | Algunos servicios o tamaños grandes **pueden no estar disponibles** | Ninguna |

**Qué plan usar para Qhatu:**
- `demo` está pensado para funcionar dentro de los créditos; empieza con el plan gratuito.
- `produccion` usa instancias grandes (`db.m6g.large`, `mq.m7g.large`, nodos de OpenSearch dedicados) que el plan gratuito **podría no permitir**. Si `terraform apply` falla con un error de cuenta o de restricción, pasa al plan de pago (Billing and Cost Management → *Upgrade plan*). **Los créditos no se pierden** al cambiar de plan.

Detalles de costos y créditos: [Cuenta y costos](cuenta-y-costos.md).

## Usuario para trabajar (no uses la cuenta raíz)

1. Activa MFA en el usuario raíz.
2. En **IAM Identity Center** (recomendado) o en IAM, crea un usuario para ti con el permiso `AdministratorAccess`. Terraform crea recursos de muchos servicios (VPC, ECS, RDS, IAM, KMS...), por eso necesita permisos amplios.
3. Configura la CLI con ese usuario:

```bash
# Con IAM Identity Center
aws configure sso          # perfil, p. ej. qhatu; región sa-east-1
aws sso login --profile qhatu
export AWS_PROFILE=qhatu

# Comprueba quién eres
aws sts get-caller-identity
```

> En Windows usa **Git Bash** o WSL para los comandos de esta guía (son de bash). En PowerShell, `export AWS_PROFILE=qhatu` se escribe `$env:AWS_PROFILE = "qhatu"`.

## Herramientas

| Herramienta | Versión | Para qué | Comprobar |
|---|---|---|---|
| AWS CLI | 2.x | Crear secretos, usuarios de prueba, ver recursos | `aws --version` |
| Terraform | ≥ 1.10 (probado con 1.17) | Crear la infraestructura | `terraform version` |
| Docker | Docker Desktop o Engine con buildx | Construir las imágenes | `docker version` |
| Node.js | 22 | Construir la PWA y el back-office | `node --version` |
| jq | 1.6+ | Lo usan los scripts | `jq --version` |
| Git | cualquiera | El script etiqueta las imágenes con el hash del commit | `git --version` |
| TFLint (opcional) | ≥ 0.50 | Revisar el Terraform | `tflint --version` |

Instalación rápida:
- **Windows**: `winget install Amazon.AWSCLI Hashicorp.Terraform Docker.DockerDesktop OpenJS.NodeJS.LTS jqlang.jq`
- **macOS**: `brew install awscli terraform jq node@22` y Docker Desktop.
- **Linux**: paquetes de tu distribución; Terraform desde <https://developer.hashicorp.com/terraform/install>.

## Cuotas de la cuenta

Las cuentas nuevas tienen cuotas bajas. Antes de levantar `produccion`, revisa en **Service Quotas** (región sa-east-1):

| Cuota | Qué necesita `produccion` |
|---|---|
| Fargate On-Demand vCPU | ~9 vCPU con las tareas mínimas (hasta ~25 con autoescalado al máximo) |
| Fargate Spot vCPU (solo `demo`) | ~3 vCPU |
| EC2-VPC Elastic IPs | 2 (una por NAT Gateway) |
| VPC interface endpoints por VPC | 5 |

Si alguna está por debajo, pide el aumento en Service Quotas; suele tardar de minutos a un día.

## Comprobar que todo está listo

```bash
aws sts get-caller-identity          # tu cuenta
terraform version                    # >= 1.10
docker buildx version
node --version                       # v22.x
```

[⬅️ Índice](README.md) | [Siguiente: Cuenta y costos ➡️](cuenta-y-costos.md)
