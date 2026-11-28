# Variables del entorno (idénticas en los tres entornos). Los tipos detallados y las
# validaciones están en modulos/plataforma/variables.tf.

variable "region" {
  description = "Región de AWS"
  type        = string
  default     = "sa-east-1"
}

variable "entorno" {
  description = "produccion, staging o demo"
  type        = string
}

variable "cidr_vpc" {
  description = "CIDR de la VPC"
  type        = string
  default     = "10.20.0.0/16"
}

variable "red" {
  description = "Topología de red (ver modulos/plataforma)"
  type        = any
}

variable "despliegue" {
  description = "Despliegue y cómputo (ver modulos/plataforma)"
  type        = any
}

variable "seguridad" {
  description = "Opciones de seguridad (ver modulos/plataforma)"
  type        = any
}

variable "rds" {
  description = "Amazon RDS for PostgreSQL (ver modulos/plataforma)"
  type        = any
}

variable "redis" {
  description = "Amazon ElastiCache for Redis (ver modulos/plataforma)"
  type        = any
}

variable "mq" {
  description = "Amazon MQ for RabbitMQ (ver modulos/plataforma)"
  type        = any
}

variable "opensearch" {
  description = "Amazon OpenSearch Service (ver modulos/plataforma)"
  type        = any
}

variable "servicios" {
  description = "CPU, memoria y tareas mínimas/máximas por unidad (ver modulos/plataforma)"
  type        = any
}

variable "funciones" {
  description = "Adaptadores y modelos (ver modulos/plataforma)"
  type        = any
}

variable "imagenes" {
  description = "Digest de cada imagen; lo escribe scripts/publicar-imagenes.sh en imagenes.auto.tfvars.json"
  type        = map(string)
  default     = {}
}

variable "dias_retencion_logs" {
  description = "Retención de logs en días"
  type        = number
  default     = 30
}

variable "correos_alertas" {
  description = "Correos que reciben las alertas"
  type        = list(string)
  default     = []
}

variable "repositorio_github" {
  description = "Repositorio de GitHub (organizacion/nombre) autorizado a desplegar"
  type        = string
  default     = null
}

variable "oidc_github_arn" {
  description = "ARN del proveedor OIDC de GitHub (salida oidc_github_arn de bootstrap/)"
  type        = string
  default     = null
}
