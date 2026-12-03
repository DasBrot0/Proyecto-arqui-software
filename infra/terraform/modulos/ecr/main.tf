# Módulo ecr: un repositorio privado por imagen (10.2, Seguridad en contenedores, capa Registro)
# - Etiquetas inmutables: la etiqueta es el hash del commit y no se puede reescribir.
# - Escaneo al subir (escaneo básico de ECR).
# - Política de ciclo de vida: conserva las últimas N imágenes.
# - Regla de caché de ECR Public: permite bajar imágenes públicas (p. ej. postgres para el
#   inicializador de bases) a través de los endpoints de ECR, incluso sin NAT (demo).

variable "prefijo" {
  description = "Prefijo de los repositorios (p. ej. qhatu-demo)"
  type        = string
}

variable "imagenes" {
  description = "Nombres de las imágenes (una por Dockerfile del monorepo)"
  type        = list(string)
}

variable "kms_key_arn" {
  description = "Llave KMS para cifrar las imágenes"
  type        = string
}

variable "conservar_imagenes" {
  description = "Cantidad de imágenes que se conservan por repositorio"
  type        = number
  default     = 30
}

variable "borrar_con_imagenes" {
  description = "Permite que terraform destroy borre repositorios con imágenes (true en demo)"
  type        = bool
  default     = false
}

variable "cache_ecr_publico" {
  description = "Crea la regla de caché (pull through) para public.ecr.aws"
  type        = bool
  default     = true
}

resource "aws_ecr_repository" "imagen" {
  for_each             = toset(var.imagenes)
  name                 = "${var.prefijo}/${each.key}"
  image_tag_mutability = "IMMUTABLE"
  force_delete         = var.borrar_con_imagenes

  image_scanning_configuration {
    scan_on_push = true
  }

  encryption_configuration {
    encryption_type = "KMS"
    kms_key         = var.kms_key_arn
  }
}

resource "aws_ecr_lifecycle_policy" "imagen" {
  for_each   = aws_ecr_repository.imagen
  repository = each.value.name
  policy = jsonencode({
    rules = [{
      rulePriority = 1
      description  = "Conservar las ultimas ${var.conservar_imagenes} imagenes"
      selection = {
        tagStatus   = "any"
        countType   = "imageCountMoreThan"
        countNumber = var.conservar_imagenes
      }
      action = { type = "expire" }
    }]
  })
}

resource "aws_ecr_pull_through_cache_rule" "ecr_publico" {
  count                 = var.cache_ecr_publico ? 1 : 0
  ecr_repository_prefix = "${var.prefijo}-ecr-public"
  upstream_registry_url = "public.ecr.aws"
}

output "urls" {
  description = "URL de cada repositorio por nombre de imagen"
  value       = { for k, r in aws_ecr_repository.imagen : k => r.repository_url }
}

output "arns" {
  description = "ARN de cada repositorio por nombre de imagen"
  value       = { for k, r in aws_ecr_repository.imagen : k => r.arn }
}

output "prefijo_cache_publico" {
  description = "Prefijo para bajar imágenes de public.ecr.aws a través de ECR"
  value       = try(aws_ecr_pull_through_cache_rule.ecr_publico[0].ecr_repository_prefix, null)
}
