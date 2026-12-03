variable "nombre_dominio" {
  description = "Nombre del dominio (máximo 28 caracteres)"
  type        = string
}

variable "version_motor" {
  description = "Versión de OpenSearch"
  type        = string
  default     = "OpenSearch_2.19"
}

variable "tipo_instancia" {
  description = "Tipo de los nodos de datos"
  type        = string
}

variable "cantidad_nodos" {
  description = "Nodos de datos (2 = uno por zona en produccion; 1 en demo)"
  type        = number
}

variable "maestros_dedicados" {
  description = "Cantidad de nodos maestros dedicados (0 = sin maestros dedicados)"
  type        = number
  default     = 0
}

variable "tipo_maestro" {
  description = "Tipo de los nodos maestros dedicados"
  type        = string
  default     = null
}

variable "volumen_gb" {
  description = "Tamaño del volumen EBS gp3 por nodo de datos"
  type        = number
  default     = 20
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
