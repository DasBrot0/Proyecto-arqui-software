# Módulo almacenamiento: buckets S3 privados y CloudFront (tier de presentación, ADR-GLO-08).
# - web y backoffice: estáticos de las SPA, servidos por CloudFront con Origin Access Control.
# - imagenes: imágenes de producto, servidas por la distribución web en /imagenes/*.
# - cargas, evidencias y couriers: solo para los servicios (por el endpoint de S3 de la VPC).

variable "nombre" {
  description = "Prefijo de nombres (p. ej. qhatu-produccion)"
  type        = string
}

variable "sufijo" {
  description = "Sufijo para que los nombres de bucket sean únicos (p. ej. el ID de la cuenta)"
  type        = string
}

variable "kms_key_arn" {
  description = "Llave KMS de los buckets privados de datos"
  type        = string
}

variable "borrar_con_objetos" {
  description = "terraform destroy vacía los buckets (true en demo)"
  type        = bool
  default     = false
}

variable "clase_precio" {
  description = "Clase de precio de CloudFront (PriceClass_All incluye los puntos de presencia de Sudamérica)"
  type        = string
  default     = "PriceClass_All"
}

locals {
  estaticos = ["web", "backoffice", "imagenes"]
  datos     = ["cargas", "evidencias", "couriers"]
  todos     = concat(local.estaticos, local.datos)
  # Políticas administradas de CloudFront
  cache_optimizada    = "658327ea-f89d-4fab-a63d-7e88639e58f6" # CachingOptimized
  cabeceras_seguridad = "67f7725c-6f97-4210-82d7-5512b31e9d03" # SecurityHeadersPolicy
  distribuciones      = { web = "web", backoffice = "backoffice" }
}

resource "aws_s3_bucket" "bucket" {
  for_each      = toset(local.todos)
  bucket        = "${var.nombre}-${each.key}-${var.sufijo}"
  force_destroy = var.borrar_con_objetos
}

resource "aws_s3_bucket_ownership_controls" "bucket" {
  for_each = aws_s3_bucket.bucket
  bucket   = each.value.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_public_access_block" "bucket" {
  for_each                = aws_s3_bucket.bucket
  bucket                  = each.value.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_server_side_encryption_configuration" "bucket" {
  for_each = aws_s3_bucket.bucket
  bucket   = each.value.id
  rule {
    # Los estáticos usan SSE-S3 para que CloudFront los lea sin permisos de KMS
    apply_server_side_encryption_by_default {
      sse_algorithm     = contains(local.datos, each.key) ? "aws:kms" : "AES256"
      kms_master_key_id = contains(local.datos, each.key) ? var.kms_key_arn : null
    }
    bucket_key_enabled = contains(local.datos, each.key)
  }
}

resource "aws_s3_bucket_versioning" "evidencias" {
  bucket = aws_s3_bucket.bucket["evidencias"].id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "temporales" {
  for_each = toset(["cargas", "couriers"])
  bucket   = aws_s3_bucket.bucket[each.key].id
  rule {
    id     = "expirar-archivos-procesados"
    status = "Enabled"
    filter {}
    expiration {
      days = 90
    }
    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }
}

# Solo HTTPS en todos los buckets
data "aws_iam_policy_document" "bucket" {
  for_each = aws_s3_bucket.bucket

  statement {
    sid       = "SoloHTTPS"
    effect    = "Deny"
    actions   = ["s3:*"]
    resources = [each.value.arn, "${each.value.arn}/*"]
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

  dynamic "statement" {
    for_each = contains(local.estaticos, each.key) ? [1] : []
    content {
      sid       = "LecturaDesdeCloudFront"
      actions   = ["s3:GetObject"]
      resources = ["${each.value.arn}/*"]
      principals {
        type        = "Service"
        identifiers = ["cloudfront.amazonaws.com"]
      }
      condition {
        test     = "StringEquals"
        variable = "AWS:SourceArn"
        values   = [each.key == "backoffice" ? aws_cloudfront_distribution.spa["backoffice"].arn : aws_cloudfront_distribution.spa["web"].arn]
      }
    }
  }
}

resource "aws_s3_bucket_policy" "bucket" {
  for_each   = aws_s3_bucket.bucket
  bucket     = each.value.id
  policy     = data.aws_iam_policy_document.bucket[each.key].json
  depends_on = [aws_s3_bucket_public_access_block.bucket]
}

# --- CloudFront ---

resource "aws_cloudfront_origin_access_control" "s3" {
  name                              = "${var.nombre}-s3"
  description                       = "Acceso de CloudFront a los buckets privados"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always"
  signing_protocol                  = "sigv4"
}

resource "aws_cloudfront_distribution" "spa" {
  for_each            = local.distribuciones
  enabled             = true
  comment             = "${var.nombre} ${each.key}"
  default_root_object = "index.html"
  price_class         = var.clase_precio
  http_version        = "http2and3"

  origin {
    origin_id                = "spa"
    domain_name              = aws_s3_bucket.bucket[each.value].bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.s3.id
  }

  # La distribución web sirve también las imágenes de producto (bucket imagenes, prefijo imagenes/)
  dynamic "origin" {
    for_each = each.key == "web" ? [1] : []
    content {
      origin_id                = "imagenes"
      domain_name              = aws_s3_bucket.bucket["imagenes"].bucket_regional_domain_name
      origin_access_control_id = aws_cloudfront_origin_access_control.s3.id
    }
  }

  default_cache_behavior {
    target_origin_id           = "spa"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS"]
    cached_methods             = ["GET", "HEAD"]
    compress                   = true
    cache_policy_id            = local.cache_optimizada
    response_headers_policy_id = local.cabeceras_seguridad
  }

  dynamic "ordered_cache_behavior" {
    for_each = each.key == "web" ? [1] : []
    content {
      path_pattern               = "/imagenes/*"
      target_origin_id           = "imagenes"
      viewer_protocol_policy     = "redirect-to-https"
      allowed_methods            = ["GET", "HEAD"]
      cached_methods             = ["GET", "HEAD"]
      compress                   = true
      cache_policy_id            = local.cache_optimizada
      response_headers_policy_id = local.cabeceras_seguridad
    }
  }

  # SPA: las rutas del cliente devuelven index.html
  custom_error_response {
    error_code            = 403
    response_code         = 200
    response_page_path    = "/index.html"
    error_caching_min_ttl = 10
  }

  custom_error_response {
    error_code            = 404
    response_code         = 200
    response_page_path    = "/index.html"
    error_caching_min_ttl = 10
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }
}

output "buckets" {
  description = "Nombre de cada bucket"
  value       = { for k, b in aws_s3_bucket.bucket : k => b.bucket }
}

output "buckets_arn" {
  description = "ARN de cada bucket"
  value       = { for k, b in aws_s3_bucket.bucket : k => b.arn }
}

output "urls" {
  description = "URL pública de cada distribución (web y backoffice)"
  value       = { for k, d in aws_cloudfront_distribution.spa : k => "https://${d.domain_name}" }
}

output "distribuciones" {
  description = "ID de cada distribución (para invalidar la caché)"
  value       = { for k, d in aws_cloudfront_distribution.spa : k => d.id }
}

output "distribuciones_arn" {
  description = "ARN de cada distribución"
  value       = { for k, d in aws_cloudfront_distribution.spa : k => d.arn }
}
