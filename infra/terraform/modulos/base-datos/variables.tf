variable "identificador" {
  description = "Identificador de la instancia (p. ej. qhatu-produccion-compartida)"
  type        = string
}

variable "clase_instancia" {
  description = "Clase de la instancia (db.t4g.micro en demo, db.m6g.large en produccion)"
  type        = string
}

variable "bases" {
  description = "Bases lógicas a crear; cada una con su propio usuario (una base y un usuario por módulo, ADR-GLO-04)"
  type        = list(string)
}

variable "multi_az" {
  description = "Réplica en espera en otra zona con conmutación automática"
  type        = bool
}

variable "version_motor" {
  description = "Versión mayor de PostgreSQL"
  type        = string
  default     = "16"
}

variable "almacenamiento_gb" {
  description = "Almacenamiento inicial (GB, gp3)"
  type        = number
  default     = 20
}

variable "almacenamiento_max_gb" {
  description = "Tope del autoescalado de almacenamiento (GB)"
  type        = number
  default     = 100
}

variable "retencion_backups_dias" {
  description = "Días de backups automáticos (0 los desactiva)"
  type        = number
  default     = 7
}

variable "proteccion_borrado" {
  description = "Protección contra borrado (true en produccion)"
  type        = bool
  default     = false
}

variable "snapshot_final" {
  description = "Toma un snapshot final al destruir (false en demo para no dejar costos)"
  type        = bool
  default     = true
}

variable "zona" {
  description = "Zona de la instancia cuando no es Multi-AZ (la misma de las tareas)"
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
  description = "Llave KMS (almacenamiento, secretos y Performance Insights)"
  type        = string
}

variable "sns_arn" {
  description = "Tema SNS para los eventos de la instancia (conmutación, fallas)"
  type        = string
  default     = null
}

variable "dias_retencion_logs" {
  description = "Retención de los logs de PostgreSQL exportados a CloudWatch"
  type        = number
  default     = 30
}

variable "notificar_eventos" {
  description = "Suscribe los eventos de la instancia al tema SNS (sns_arn)"
  type        = bool
  default     = true
}
