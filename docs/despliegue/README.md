# Guía de despliegue de Qhatu en AWS

Esta guía explica cómo levantar Qhatu en AWS con Terraform, cómo verificar que funciona y cómo **destruirlo para que no siga cobrando**. Está escrita para el equipo del curso: no hace falta experiencia previa con AWS, pero sí seguir los pasos en orden.

> Hoy Qhatu **no está desplegado** (por costo). Todo lo necesario para desplegarlo está en `infra/terraform` y en `.github/workflows/despliegue.yml`, y se validó sin AWS (`terraform validate`, `terraform test` con proveedores simulados y `tflint`).

## Índice

| # | Documento | Para qué |
|---|---|---|
| 1 | [Prerrequisitos](prerrequisitos.md) | Cuenta de AWS, plan gratuito o de pago, herramientas (AWS CLI, Terraform, Docker, Node) |
| 2 | [Cuenta y costos](cuenta-y-costos.md) | **Leer antes de crear nada**: alerta de presupuesto, costo por hora de `demo` y `produccion`, créditos |
| 3 | [Primer despliegue](primer-despliegue.md) | Estado remoto, `terraform apply`, imágenes, bases de datos, frontend y usuarios de prueba |
| 4 | [Configuración](configuracion.md) | Variables de entorno y secretos de cada servicio, y de dónde sale cada uno |
| 5 | [Habilitar Bedrock](bedrock.md) | Opcional: usar Claude y Titan de verdad en lugar del modelo simulado |
| 6 | [CI/CD](cicd.md) | GitHub Actions con OIDC, secretos del repositorio y aprobación manual en `produccion` |
| 7 | [Verificación](verificacion.md) | URLs, pruebas con curl, prueba del WebSocket y prueba de conmutación por error |
| 8 | [Destruir todo](destruir.md) | `terraform destroy` y cómo comprobar que no quedó nada cobrando |
| 9 | [Problemas comunes](problemas-comunes.md) | Errores frecuentes y cómo resolverlos |

## Visión general

La arquitectura desplegada es la del diagrama de despliegue del informe (sección 10.4): región **sa-east-1 (São Paulo)**, una VPC con subredes pública, privada y aislada por zona, microservicios en **ECS Fargate** y almacenes gestionados.

```
Navegador ──► CloudFront ──► S3 (PWA, back-office, imágenes)
    │
    ├─► API Gateway HTTP API (JWT de Cognito) ──VPC Link──► ALB interno ──► tareas ECS
    │                                                         (un listener por servicio)
    └─► API Gateway WebSocket API ──VPC Link──► NLB interno ──► svc-tiempo-real

Tareas ECS (subred privada) ──► RDS PostgreSQL, ElastiCache Redis, Amazon MQ, OpenSearch (subred aislada)
                            ──► Secrets Manager, ECR, CloudWatch, S3, Bedrock (endpoints de VPC)
                            ──► terceros (NAT Gateway)
```

### Estructura de `infra/terraform`

| Carpeta | Contenido |
|---|---|
| `bootstrap/` | Lo que se crea una sola vez por cuenta: bucket del estado, proveedor OIDC de GitHub, rol de logs de API Gateway, rol de OpenSearch y alerta de presupuesto |
| `modulos/plataforma` | Compone todo el sistema; los tres entornos lo llaman |
| `modulos/servicio-ecs` | Módulo genérico de una unidad de ECS (servicio o tarea programada) con la línea base de seguridad de 10.2 |
| `modulos/*` | `red`, `balanceo`, `api-http`, `api-websocket`, `identidad`, `base-datos`, `cache`, `mensajeria`, `busqueda`, `almacenamiento`, `secretos`, `ecr`, `cluster-ecs`, `observabilidad`, `cicd` |
| `entornos/<entorno>` | `produccion`, `staging` y `demo`: mismo código, distinto `terraform.tfvars` |
| `scripts/publicar-imagenes.sh` | Publica las imágenes en ECR desde tu máquina (primer despliegue) |

### Los tres entornos

| | `demo` | `staging` | `produccion` |
|---|---|---|---|
| Para qué | Mostrar el sistema unas horas con los créditos | Pruebas de carga y de despliegue | La topología de 10.4 |
| Zonas | 1 | 2 | 2 |
| NAT Gateway | No (endpoints de VPC; terceros simulados) | 1 por zona | 1 por zona |
| RDS | 1 instancia `db.t4g.micro` con las 5 bases | Compartida + pagos, Multi-AZ, `db.t4g.medium` | Compartida + pagos, Multi-AZ, `db.m6g.large` |
| Redis | `cache.t4g.micro`, sin réplica | `cache.t4g.small` + réplica | `cache.m6g.large` + réplica |
| Amazon MQ | `mq.m7g.medium`, 1 instancia | Clúster de 3 nodos | Clúster de 3 nodos |
| OpenSearch | 1 nodo `t3.small.search` | 2 datos + 3 maestros | 2 datos + 3 maestros |
| Tareas por servicio | 1 (Fargate Spot) | 2 | Las de 10.4 (mín. 1 por zona) |
| Despliegue | Rolling | Blue/green (CodeDeploy) | Blue/green (CodeDeploy) |
| Asistente | `MODELO_LENGUAJE=simulado` | Bedrock | Bedrock |
| Costo aprox. | ~0.55 USD/h | ~2.5 USD/h | ~4.5 USD/h |

`demo` **no cumple** los escenarios de disponibilidad ni de rendimiento (una sola zona y una sola instancia de cada almacén): sirve para demostrar los flujos, no los atributos de calidad.

## Recomendación

1. Crea la [alerta de presupuesto](cuenta-y-costos.md#1-crea-una-alerta-de-presupuesto-antes-de-todo) antes de cualquier otra cosa.
2. Prueba todo en **`demo`** (~0.55 USD/h). Destrúyelo al terminar cada sesión.
3. Levanta **`produccion` solo unas horas** para la demo final (por ejemplo, la mañana de la presentación), haz la [prueba de conmutación por error](verificacion.md#5-prueba-de-conmutación-por-error-solo-produccion) y destrúyelo el mismo día.
4. Después de cada `terraform destroy`, revisa la [lista de verificación](destruir.md#3-verifica-que-no-quedó-nada).

## Ejecución local

Para desarrollar no necesitas AWS: todo el sistema corre con `docker compose`. Sigue la sección **Entorno local** del [README principal del repositorio](../../README.md#entorno-local). Esta guía no la repite.
