variable "identificador" {
  description = "Identificador de la instancia"
  type        = string
}

variable "clase_instancia" {
  description = "Clase de la instancia"
  type        = string
}

variable "bases" {
  description = "Bases lógicas a crear"
  type        = list(string)
}

variable "multi_az" {
  description = "Réplica en espera en otra zona"
  type        = bool
}

variable "subredes_privadas" {
  description = "Subredes privadas"
  type        = list(string)
}
