variable "identificador" {
  description = "Identificador del grupo de replicación"
  type        = string
}

variable "tipo_nodo" {
  description = "Tipo de nodo (cache.t4g.micro en demo)"
  type        = string
}

variable "replicas" {
  description = "Réplicas además del nodo principal (1 en produccion: réplica en la otra zona con conmutación automática)"
  type        = number
  default     = 1
}

variable "version_motor" {
  description = "Versión de Redis OSS"
  type        = string
  default     = "7.1"
}

variable "retencion_snapshots_dias" {
  description = "Días de snapshots automáticos (0 los desactiva)"
  type        = number
  default     = 7
}

variable "zona" {
  description = "Zona del nodo cuando no hay réplicas (la misma de las tareas)"
  type        = string
  default     = null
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

variable "sns_arn" {
  description = "Tema SNS para eventos (conmutación)"
  type        = string
  default     = null
}
