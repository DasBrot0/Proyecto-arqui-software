variable "nombre_dominio" {
  description = "Nombre del dominio"
  type        = string
}

variable "tipo_instancia" {
  description = "Tipo de instancia"
  type        = string
}

variable "cantidad_nodos" {
  description = "Cantidad de nodos"
  type        = number
}

variable "subredes_privadas" {
  description = "Subredes privadas"
  type        = list(string)
}
