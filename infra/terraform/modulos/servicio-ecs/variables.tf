variable "nombre" {
  description = "Nombre del servicio (por ejemplo svc-pedidos)"
  type        = string
}

variable "imagen" {
  description = "URI de la imagen en ECR"
  type        = string
}

variable "cpu" {
  description = "CPU de la tarea"
  type        = number
}

variable "memoria" {
  description = "Memoria de la tarea (MiB)"
  type        = number
}

variable "tareas_min" {
  description = "Mínimo de tareas"
  type        = number
}

variable "tareas_max" {
  description = "Máximo de tareas"
  type        = number
}

variable "subredes_privadas" {
  description = "Subredes privadas"
  type        = list(string)
}

variable "puerto_contenedor" {
  description = "Puerto del contenedor (3000)"
  type        = number
}
