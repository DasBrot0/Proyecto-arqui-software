variable "nombre" {
  description = "Prefijo de nombres (p. ej. qhatu-produccion)"
  type        = string
}

variable "cidr_vpc" {
  description = "Bloque CIDR de la VPC"
  type        = string
  default     = "10.20.0.0/16"
}

variable "cantidad_zonas" {
  description = "Zonas de disponibilidad (2 en produccion y staging, 1 en demo)"
  type        = number
  validation {
    condition     = var.cantidad_zonas >= 1 && var.cantidad_zonas <= 3
    error_message = "cantidad_zonas debe estar entre 1 y 3."
  }
}

variable "nat_por_zona" {
  description = "Crea un NAT Gateway por zona. En demo es false: las subredes privadas no salen a Internet."
  type        = bool
}

variable "endpoints_interfaz" {
  description = "Servicios con endpoint de VPC de tipo interfaz (sufijo después de com.amazonaws.<region>.)"
  type        = list(string)
  default     = ["ecr.api", "ecr.dkr", "logs", "secretsmanager", "bedrock-runtime"]
}

variable "registros_flujo" {
  description = "Activa VPC Flow Logs (solo tráfico rechazado) hacia CloudWatch Logs"
  type        = bool
  default     = false
}

variable "dias_retencion_logs" {
  description = "Retención de los Flow Logs en días"
  type        = number
  default     = 30
}

variable "kms_key_arn" {
  description = "Llave KMS para cifrar los logs"
  type        = string
  default     = null
}
