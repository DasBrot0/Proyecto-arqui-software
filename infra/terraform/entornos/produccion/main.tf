# Entorno produccion: compone los módulos reutilizables.
# Esqueleto: las llamadas están comentadas hasta que los módulos tengan recursos.

variable "entorno" { type = string }
variable "tareas_min" { type = number }
variable "tareas_max" { type = number }
variable "clase_instancia_bd" { type = string }
variable "multi_az" { type = bool }
variable "tipo_nodo_redis" { type = string }
variable "tipo_instancia_mq" { type = string }
variable "cantidad_nodos_os" { type = number }

# module "base_datos" {
#   source            = "../../modulos/base-datos"
#   identificador     = "qhatu-${var.entorno}"
#   clase_instancia   = var.clase_instancia_bd
#   bases             = ["pedidos", "vendedores", "catalogo", "logistica"] # pagos usa instancia propia
#   multi_az          = var.multi_az
#   subredes_privadas = []
# }

# module "base_datos_pagos" {
#   source            = "../../modulos/base-datos"
#   identificador     = "qhatu-pagos-${var.entorno}"
#   clase_instancia   = var.clase_instancia_bd
#   bases             = ["pagos"]
#   multi_az          = var.multi_az
#   subredes_privadas = []
# }

# module "cache" {
#   source            = "../../modulos/cache"
#   identificador     = "qhatu-${var.entorno}"
#   tipo_nodo         = var.tipo_nodo_redis
#   subredes_privadas = []
# }

# module "mensajeria" {
#   source            = "../../modulos/mensajeria"
#   nombre            = "qhatu-${var.entorno}"
#   tipo_instancia    = var.tipo_instancia_mq
#   subredes_privadas = []
# }

# module "busqueda" {
#   source            = "../../modulos/busqueda"
#   nombre_dominio    = "qhatu-${var.entorno}"
#   tipo_instancia    = "t3.small.search"
#   cantidad_nodos    = var.cantidad_nodos_os
#   subredes_privadas = []
# }

# Un servicio ECS por microservicio:
# module "servicio" {
#   source     = "../../modulos/servicio-ecs"
#   for_each   = toset(["svc-pedidos", "svc-notificaciones", "svc-vendedores", "svc-catalogo", "svc-busqueda", "svc-logistica", "svc-pagos"])
#   nombre     = each.key
#   tareas_min = var.tareas_min
#   tareas_max = var.tareas_max
#   # imagen, cpu, memoria, subredes_privadas, ...
# }
