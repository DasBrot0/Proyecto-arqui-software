# Módulo cicd: rol IAM que asume GitHub Actions por OIDC (sin llaves estáticas, ADR-CAT-07).
# Solo lo puede asumir un job del repositorio indicado que corre en el GitHub Environment del
# mismo nombre que el entorno (en produccion ese Environment exige aprobación manual).

variable "nombre" {
  description = "Prefijo de nombres (p. ej. qhatu-produccion)"
  type        = string
}

variable "entorno" {
  description = "Entorno (nombre del GitHub Environment)"
  type        = string
}

variable "repositorio_github" {
  description = "Repositorio en formato organizacion/nombre"
  type        = string
}

variable "oidc_github_arn" {
  description = "ARN del proveedor OIDC de GitHub (lo crea bootstrap/)"
  type        = string
}

variable "repos_ecr_arn" {
  description = "ARN de los repositorios ECR del entorno"
  type        = list(string)
}

variable "cluster_arn" {
  description = "ARN del clúster ECS"
  type        = string
}

variable "roles_pasables" {
  description = "Roles que el pipeline puede pasar a ECS (ejecución y tareas)"
  type        = list(string)
}

variable "buckets_frontend_arn" {
  description = "Buckets de la PWA y del back-office"
  type        = list(string)
}

variable "distribuciones_arn" {
  description = "Distribuciones de CloudFront (invalidación)"
  type        = list(string)
}

variable "kms_key_arn" {
  description = "Llave KMS de ECR"
  type        = string
}

data "aws_region" "actual" {}
data "aws_caller_identity" "actual" {}
data "aws_partition" "actual" {}

data "aws_iam_policy_document" "confianza" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = [var.oidc_github_arn]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.repositorio_github}:environment:${var.entorno}"]
    }
  }
}

resource "aws_iam_role" "github" {
  name                 = "${var.nombre}-github-actions"
  assume_role_policy   = data.aws_iam_policy_document.confianza.json
  max_session_duration = 3600
}

locals {
  arn_base = "arn:${data.aws_partition.actual.partition}"
  cuenta   = data.aws_caller_identity.actual.account_id
  region   = data.aws_region.actual.region
}

data "aws_iam_policy_document" "despliegue" {
  statement {
    sid       = "TokenECR"
    actions   = ["ecr:GetAuthorizationToken"]
    resources = ["*"]
  }
  statement {
    sid = "PublicarImagenes"
    actions = [
      "ecr:BatchCheckLayerAvailability",
      "ecr:BatchGetImage",
      "ecr:CompleteLayerUpload",
      "ecr:DescribeImages",
      "ecr:DescribeImageScanFindings",
      "ecr:InitiateLayerUpload",
      "ecr:PutImage",
      "ecr:UploadLayerPart",
    ]
    resources = var.repos_ecr_arn
  }
  statement {
    sid       = "CifradoECR"
    actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
    resources = [var.kms_key_arn]
  }
  statement {
    sid = "DefinicionesDeTarea"
    actions = [
      "ecs:DescribeTaskDefinition",
      "ecs:RegisterTaskDefinition",
      "ecs:ListTaskDefinitions",
    ]
    resources = ["*"] # estas acciones no admiten restricción por recurso
  }
  statement {
    sid       = "ServiciosECS"
    actions   = ["ecs:DescribeServices", "ecs:UpdateService"]
    resources = ["${local.arn_base}:ecs:${local.region}:${local.cuenta}:service/${element(split("/", var.cluster_arn), 1)}/*"]
  }
  statement {
    sid       = "TareasUnicas"
    actions   = ["ecs:RunTask", "ecs:DescribeTasks"]
    resources = ["*"]
    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = [var.cluster_arn]
    }
  }
  statement {
    sid       = "PasarRoles"
    actions   = ["iam:PassRole"]
    resources = var.roles_pasables
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["ecs-tasks.amazonaws.com"]
    }
  }
  statement {
    sid = "CodeDeploy"
    actions = [
      "codedeploy:CreateDeployment",
      "codedeploy:GetDeployment",
      "codedeploy:GetDeploymentConfig",
      "codedeploy:GetDeploymentGroup",
      "codedeploy:GetApplication",
      "codedeploy:GetApplicationRevision",
      "codedeploy:RegisterApplicationRevision",
    ]
    resources = [
      "${local.arn_base}:codedeploy:${local.region}:${local.cuenta}:application:${var.nombre}-*",
      "${local.arn_base}:codedeploy:${local.region}:${local.cuenta}:deploymentgroup:${var.nombre}-*/*",
      "${local.arn_base}:codedeploy:${local.region}:${local.cuenta}:deploymentconfig:*",
    ]
  }
  statement {
    sid       = "PublicarFrontend"
    actions   = ["s3:ListBucket", "s3:PutObject", "s3:DeleteObject", "s3:GetObject"]
    resources = concat(var.buckets_frontend_arn, [for b in var.buckets_frontend_arn : "${b}/*"])
  }
  statement {
    sid       = "InvalidarCloudFront"
    actions   = ["cloudfront:CreateInvalidation"]
    resources = var.distribuciones_arn
  }
  statement {
    sid       = "LeerSalidasDelEntorno"
    actions   = ["ssm:GetParameter", "ssm:GetParametersByPath"]
    resources = ["${local.arn_base}:ssm:${local.region}:${local.cuenta}:parameter/qhatu/${var.entorno}/*"]
  }
}

resource "aws_iam_role_policy" "despliegue" {
  name   = "despliegue"
  role   = aws_iam_role.github.id
  policy = data.aws_iam_policy_document.despliegue.json
}

output "rol_arn" {
  description = "Rol para aws-actions/configure-aws-credentials (secreto AWS_ROL_DESPLIEGUE del Environment)"
  value       = aws_iam_role.github.arn
}
