variable "region" {
  description = "Región de AWS donde vive el estado"
  type        = string
  default     = "sa-east-1"
}

variable "nombre_bucket_estado" {
  description = "Nombre global único del bucket del estado de Terraform (agrega un sufijo propio, p. ej. el ID de la cuenta)"
  type        = string
}

variable "crear_oidc_github" {
  description = "Crea el proveedor OIDC de GitHub Actions (uno por cuenta). Ponlo en false si la cuenta ya lo tiene."
  type        = bool
  default     = true
}

variable "crear_rol_opensearch" {
  description = "Crea el rol vinculado de OpenSearch (necesario para dominios en VPC; uno por cuenta). false si ya existe."
  type        = bool
  default     = true
}

variable "presupuesto_mensual_usd" {
  description = "Presupuesto mensual de la cuenta en USD para la alerta de AWS Budgets (0 = no crear)"
  type        = number
  default     = 50
}

variable "correo_presupuesto" {
  description = "Correo que recibe las alertas del presupuesto"
  type        = string
  default     = null
}
