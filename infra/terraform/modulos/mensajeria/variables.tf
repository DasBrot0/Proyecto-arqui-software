variable "nombre" {
  description = "Nombre del broker"
  type        = string
}

variable "tipo_instancia" {
  description = "Tipo de instancia del broker"
  type        = string
}

variable "subredes_privadas" {
  description = "Subredes privadas"
  type        = list(string)
}
