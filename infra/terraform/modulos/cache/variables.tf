variable "identificador" {
  description = "Identificador del clúster"
  type        = string
}

variable "tipo_nodo" {
  description = "Tipo de nodo"
  type        = string
}

variable "subredes_privadas" {
  description = "Subredes privadas"
  type        = list(string)
}
