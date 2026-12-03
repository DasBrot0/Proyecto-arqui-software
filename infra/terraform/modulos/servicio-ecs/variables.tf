variable "nombre" {
  description = "Nombre lógico del contenedor principal (p. ej. svc-pedidos)"
  type        = string
}

variable "prefijo" {
  description = "Prefijo de recursos (p. ej. qhatu-produccion)"
  type        = string
}

variable "cluster_id" {
  description = "ARN del clúster ECS"
  type        = string
}

variable "cluster_nombre" {
  description = "Nombre del clúster ECS"
  type        = string
}

variable "rol_ejecucion_arn" {
  description = "Rol de ejecución compartido (baja la imagen, escribe logs, lee secretos)"
  type        = string
}

variable "imagen" {
  description = "Imagen del contenedor principal, referenciada por digest (repo@sha256:...)"
  type        = string
}

variable "comando" {
  description = "Comando del contenedor (null = el CMD de la imagen)"
  type        = list(string)
  default     = null
}

variable "usuario" {
  description = "Usuario (uid:gid) no root con el que corren los contenedores"
  type        = string
  default     = "1000:1000" # usuario node de node:22-alpine
}

variable "cpu" {
  description = "CPU de la tarea (unidades: 256 = 0.25 vCPU)"
  type        = number
}

variable "memoria" {
  description = "Memoria de la tarea en MiB"
  type        = number
}

variable "arquitectura" {
  description = "X86_64 o ARM64 (las imágenes deben construirse para esa arquitectura)"
  type        = string
  default     = "X86_64"
}

variable "puerto" {
  description = "Puerto del contenedor principal (null si no expone HTTP)"
  type        = number
  default     = null
}

variable "ruta_salud" {
  description = "Ruta HTTP de salud (healthcheck del contenedor y del balanceador); null = sin healthcheck"
  type        = string
  default     = "/salud"
}

variable "comando_salud" {
  description = "Comando de healthcheck del contenedor principal (formato de ECS: [\"CMD\", ...]); null = GET ruta_salud con node"
  type        = list(string)
  default     = null
}

variable "variables" {
  description = "Variables de entorno no secretas"
  type        = map(string)
  default     = {}
}

variable "secretos" {
  description = "Variables secretas: nombre de la variable => ARN de Secrets Manager (con :clave:: para JSON)"
  type        = map(string)
  default     = {}
}

variable "sidecar" {
  description = "Contenedor sidecar opcional (patrón Ambassador). El principal espera a que esté HEALTHY."
  type = object({
    nombre     = string
    imagen     = string
    puerto     = number
    ruta_salud = optional(string, "/salud")
    variables  = optional(map(string), {})
    secretos   = optional(map(string), {})
  })
  default = null
}

variable "politica_tarea_json" {
  description = "Política IAM (JSON) del rol de tarea; null = rol sin permisos"
  type        = string
  default     = null
}

variable "vpc_id" {
  description = "VPC"
  type        = string
}

variable "cidr_vpc" {
  description = "CIDR de la VPC (salida hacia almacenes, ALB y endpoints)"
  type        = string
}

variable "subredes" {
  description = "Subredes de las tareas"
  type        = list(string)
}

variable "ip_publica" {
  description = "Asigna IP pública a las tareas (solo svc-tiempo-real en demo)"
  type        = bool
  default     = false
}

variable "grupos_seguridad_extra" {
  description = "Grupos de acceso a almacenes (RDS, Redis, MQ, OpenSearch) que se agregan a la tarea"
  type        = list(string)
  default     = []
}

variable "puertos_salida_internet" {
  description = "Puertos TCP de salida hacia Internet (vía NAT o IP pública)"
  type        = list(number)
  default     = [443]
}

variable "balanceador" {
  description = "Balanceador: tipo alb (listeners propios en el ALB interno) o nlb. null = sin balanceador."
  type = object({
    tipo          = string
    lb_arn        = string
    lb_arn_suffix = optional(string)
    sg_id         = string
    puerto_prod   = number
    puerto_prueba = number
  })
  default = null
  validation {
    condition     = var.balanceador == null || contains(["alb", "nlb"], try(var.balanceador.tipo, ""))
    error_message = "balanceador.tipo debe ser alb o nlb."
  }
}

variable "blue_green" {
  description = "Despliegue blue/green con CodeDeploy (solo con balanceador). false = rolling de ECS."
  type        = bool
  default     = true
}

variable "rol_codedeploy_arn" {
  description = "Rol de servicio de CodeDeploy"
  type        = string
  default     = null
}

variable "config_despliegue" {
  description = "Configuración de CodeDeploy (null = canary 10% 5 min con ALB; AllAtOnce con NLB)"
  type        = string
  default     = null
}

variable "minutos_espera_blue" {
  description = "Minutos que blue sigue vivo después de pasar el 100% a green"
  type        = number
  default     = 15
}

variable "crear_servicio" {
  description = "false para tareas programadas: solo definición de tarea y programaciones"
  type        = bool
  default     = true
}

variable "tareas_min" {
  description = "Mínimo de tareas (también la cantidad deseada inicial)"
  type        = number
  default     = 1
}

variable "tareas_max" {
  description = "Máximo de tareas del autoescalado"
  type        = number
  default     = 1
}

variable "proveedor_capacidad" {
  description = "FARGATE o FARGATE_SPOT"
  type        = string
  default     = "FARGATE"
}

variable "escalado_cpu" {
  description = "Uso de CPU objetivo del autoescalado (porcentaje)"
  type        = number
  default     = 60
}

variable "escalado_cola" {
  description = "Escala por la profundidad de una cola de Amazon MQ (workers) en lugar de CPU"
  type = object({
    broker        = string
    cola          = string
    mensajes_meta = number
  })
  default = null
}

variable "programaciones" {
  description = "Ejecuciones con EventBridge Scheduler: clave => { expresion, comando }"
  type = map(object({
    expresion = string
    comando   = list(string)
  }))
  default = {}
}

variable "zona_horaria" {
  description = "Zona horaria de las programaciones"
  type        = string
  default     = "America/Lima"
}

variable "ecs_exec" {
  description = "Habilita ECS Exec (desactivado en produccion)"
  type        = bool
  default     = false
}

variable "kms_key_arn" {
  description = "Llave KMS de los logs"
  type        = string
}

variable "dias_retencion_logs" {
  description = "Retención de logs en días"
  type        = number
  default     = 30
}

variable "alarmas" {
  description = "Alarmas de despliegue sobre el ALB (5xx > 1% con >= 50 solicitudes/min y p95 sobre el límite)"
  type = object({
    sns_arn               = string
    latencia_p95_maxima_s = number
  })
  default = null
}

variable "con_politica_tarea" {
  description = "true si se pasa politica_tarea_json (se conoce en el plan aunque el JSON no)"
  type        = bool
  default     = false
}
