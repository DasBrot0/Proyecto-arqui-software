variable "nombre" {
  description = "Nombre del broker"
  type        = string
}

variable "tipo_instancia" {
  description = "Tipo de instancia del broker (mq.m7g.medium es el más pequeño disponible para brokers nuevos)"
  type        = string
}

variable "modo" {
  description = "SINGLE_INSTANCE (demo) o CLUSTER_MULTI_AZ (produccion y staging)"
  type        = string
  validation {
    condition     = contains(["SINGLE_INSTANCE", "CLUSTER_MULTI_AZ"], var.modo)
    error_message = "modo debe ser SINGLE_INSTANCE o CLUSTER_MULTI_AZ."
  }
}

variable "version_motor" {
  description = "Versión de RabbitMQ"
  type        = string
  default     = "3.13"
}

variable "vpc_id" {
  description = "VPC"
  type        = string
}

variable "subredes_aisladas" {
  description = "Subredes aisladas de datos"
  type        = list(string)
}

variable "kms_key_arn" {
  description = "Llave KMS (cifrado en reposo)"
  type        = string
}
