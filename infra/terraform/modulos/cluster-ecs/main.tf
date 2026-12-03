# Módulo cluster-ecs: clúster de Fargate, rol de ejecución compartido y rol de CodeDeploy.
# El rol de ejecución (baja la imagen, escribe logs y lee los secretos de `secrets`) es distinto
# del rol de tarea (permisos de la aplicación), que crea servicio-ecs con mínimo privilegio.

variable "nombre" {
  description = "Nombre del clúster (p. ej. qhatu-produccion)"
  type        = string
}

variable "kms_key_arn" {
  description = "Llave KMS de los secretos y logs"
  type        = string
}

variable "secretos_arns" {
  description = "ARN de los secretos que el rol de ejecución puede inyectar en las tareas"
  type        = list(string)
}

variable "usar_fargate_spot" {
  description = "Usa FARGATE_SPOT como estrategia por defecto (solo para demo: puede interrumpir tareas)"
  type        = bool
  default     = false
}

variable "container_insights" {
  description = "Activa CloudWatch Container Insights"
  type        = bool
  default     = true
}

data "aws_caller_identity" "actual" {}
data "aws_region" "actual" {}
data "aws_partition" "actual" {}

resource "aws_ecs_cluster" "principal" {
  name = var.nombre

  setting {
    name  = "containerInsights"
    value = var.container_insights ? "enabled" : "disabled"
  }
}

resource "aws_ecs_cluster_capacity_providers" "principal" {
  cluster_name       = aws_ecs_cluster.principal.name
  capacity_providers = ["FARGATE", "FARGATE_SPOT"]

  default_capacity_provider_strategy {
    capacity_provider = var.usar_fargate_spot ? "FARGATE_SPOT" : "FARGATE"
    weight            = 1
    base              = 0
  }
}

# --- Rol de ejecución ---

data "aws_iam_policy_document" "confianza_tareas" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.actual.account_id]
    }
  }
}

resource "aws_iam_role" "ejecucion" {
  name               = "${var.nombre}-ecs-ejecucion"
  assume_role_policy = data.aws_iam_policy_document.confianza_tareas.json
}

resource "aws_iam_role_policy_attachment" "ejecucion_base" {
  role       = aws_iam_role.ejecucion.name
  policy_arn = "arn:${data.aws_partition.actual.partition}:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

data "aws_iam_policy_document" "ejecucion_extra" {
  statement {
    sid       = "LeerSecretosDeLasTareas"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = var.secretos_arns
  }
  statement {
    sid       = "DescifrarSecretosEImagenes"
    actions   = ["kms:Decrypt"]
    resources = [var.kms_key_arn]
  }
  # Caché de ECR Public (pull through): la primera descarga crea el repositorio e importa la imagen
  statement {
    sid = "CachePullThrough"
    actions = [
      "ecr:CreateRepository",
      "ecr:BatchImportUpstreamImage",
    ]
    resources = ["arn:${data.aws_partition.actual.partition}:ecr:${data.aws_region.actual.region}:${data.aws_caller_identity.actual.account_id}:repository/${var.nombre}-ecr-public/*"]
  }
}

resource "aws_iam_role_policy" "ejecucion_extra" {
  name   = "secretos-kms"
  role   = aws_iam_role.ejecucion.id
  policy = data.aws_iam_policy_document.ejecucion_extra.json
}

# --- Rol de CodeDeploy (blue/green de ECS) ---

data "aws_iam_policy_document" "confianza_codedeploy" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["codedeploy.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "codedeploy" {
  name               = "${var.nombre}-codedeploy"
  assume_role_policy = data.aws_iam_policy_document.confianza_codedeploy.json
}

resource "aws_iam_role_policy_attachment" "codedeploy" {
  role       = aws_iam_role.codedeploy.name
  policy_arn = "arn:${data.aws_partition.actual.partition}:iam::aws:policy/AWSCodeDeployRoleForECS"
}

output "cluster_id" {
  description = "ARN del clúster"
  value       = aws_ecs_cluster.principal.id
}

output "cluster_nombre" {
  description = "Nombre del clúster"
  value       = aws_ecs_cluster.principal.name
}

output "rol_ejecucion_arn" {
  description = "ARN del rol de ejecución compartido"
  value       = aws_iam_role.ejecucion.arn
}

output "rol_codedeploy_arn" {
  description = "ARN del rol de servicio de CodeDeploy"
  value       = aws_iam_role.codedeploy.arn
}
