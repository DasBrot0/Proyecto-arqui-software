# Bootstrap: recursos que deben existir ANTES del primer `terraform init` de un entorno.
# Se aplica una sola vez por cuenta, con estado local (este directorio no tiene backend remoto).
#
# - Bucket S3 del estado: versionado, cifrado, sin acceso público y solo HTTPS.
#   El bloqueo usa el archivo .tflock en el mismo bucket (use_lockfile, Terraform >= 1.10): no hace falta DynamoDB.
# - Proveedor OIDC de GitHub Actions: es único por cuenta, por eso no vive en los entornos.

data "aws_caller_identity" "actual" {}

resource "aws_s3_bucket" "estado" {
  bucket = var.nombre_bucket_estado

  # Evita borrar por accidente el estado de todos los entornos
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_s3_bucket_versioning" "estado" {
  bucket = aws_s3_bucket.estado.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "estado" {
  bucket = aws_s3_bucket.estado.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_public_access_block" "estado" {
  bucket                  = aws_s3_bucket.estado.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "estado" {
  bucket = aws_s3_bucket.estado.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

# Las versiones antiguas del estado se borran a los 90 días
resource "aws_s3_bucket_lifecycle_configuration" "estado" {
  bucket = aws_s3_bucket.estado.id
  rule {
    id     = "versiones-antiguas"
    status = "Enabled"
    filter {}
    noncurrent_version_expiration {
      noncurrent_days = 90
    }
  }
}

data "aws_iam_policy_document" "solo_https" {
  statement {
    sid     = "SoloHTTPS"
    effect  = "Deny"
    actions = ["s3:*"]
    resources = [
      aws_s3_bucket.estado.arn,
      "${aws_s3_bucket.estado.arn}/*",
    ]
    principals {
      type        = "*"
      identifiers = ["*"]
    }
    condition {
      test     = "Bool"
      variable = "aws:SecureTransport"
      values   = ["false"]
    }
  }
}

resource "aws_s3_bucket_policy" "estado" {
  bucket = aws_s3_bucket.estado.id
  policy = data.aws_iam_policy_document.solo_https.json
}

# Proveedor OIDC de GitHub: permite que GitHub Actions asuma roles sin llaves estáticas.
# Los roles (uno por entorno) se crean en cada entorno con el módulo cicd.
resource "aws_iam_openid_connect_provider" "github" {
  count          = var.crear_oidc_github ? 1 : 0
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

# Rol vinculado al servicio de OpenSearch: lo exige un dominio dentro de una VPC.
resource "aws_iam_service_linked_role" "opensearch" {
  count            = var.crear_rol_opensearch ? 1 : 0
  aws_service_name = "opensearchservice.amazonaws.com"
}

# Alerta de costos (ver docs/despliegue/cuenta-y-costos.md): avisa al 50%, 80% y 100% del gasto
# real y cuando el pronóstico del mes supera el presupuesto.
resource "aws_budgets_budget" "mensual" {
  count        = var.presupuesto_mensual_usd > 0 && var.correo_presupuesto != null ? 1 : 0
  name         = "qhatu-mensual"
  budget_type  = "COST"
  limit_amount = tostring(var.presupuesto_mensual_usd)
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  dynamic "notification" {
    for_each = [50, 80, 100]
    content {
      comparison_operator        = "GREATER_THAN"
      threshold                  = notification.value
      threshold_type             = "PERCENTAGE"
      notification_type          = "ACTUAL"
      subscriber_email_addresses = [var.correo_presupuesto]
    }
  }

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 100
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.correo_presupuesto]
  }
}

# Rol de la cuenta para que API Gateway escriba logs en CloudWatch. Lo exigen los logs de acceso
# de la WebSocket API (las HTTP API no lo necesitan). Es uno por cuenta y región.
data "aws_iam_policy_document" "apigateway_confianza" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["apigateway.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "apigateway_logs" {
  name               = "qhatu-apigateway-cloudwatch"
  assume_role_policy = data.aws_iam_policy_document.apigateway_confianza.json
}

resource "aws_iam_role_policy_attachment" "apigateway_logs" {
  role       = aws_iam_role.apigateway_logs.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonAPIGatewayPushToCloudWatchLogs"
}

resource "aws_api_gateway_account" "cuenta" {
  cloudwatch_role_arn = aws_iam_role.apigateway_logs.arn
  depends_on          = [aws_iam_role_policy_attachment.apigateway_logs]
}
