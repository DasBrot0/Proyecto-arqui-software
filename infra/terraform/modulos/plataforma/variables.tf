# Variables de la plataforma completa. Cada entorno (entornos/<entorno>) solo cambia estos
# valores en su terraform.tfvars: el código es el mismo para produccion, staging y demo.

variable "entorno" {
  description = "produccion, staging o demo"
  type        = string
  validation {
    condition     = contains(["produccion", "staging", "demo"], var.entorno)
    error_message = "entorno debe ser produccion, staging o demo."
  }
}

variable "cidr_vpc" {
  description = "CIDR de la VPC"
  type        = string
  default     = "10.20.0.0/16"
}

variable "red" {
  description = "Topología de red"
  type = object({
    cantidad_zonas                = number                # 2 en produccion y staging; 1 en demo
    nat_por_zona                  = bool                  # false en demo (sin NAT Gateway)
    tiempo_real_en_subred_publica = optional(bool, false) # demo: svc-tiempo-real con IP pública para POST @connections
    registros_flujo               = optional(bool, false)
  })
}

variable "despliegue" {
  description = "Despliegue y cómputo"
  type = object({
    blue_green        = bool                  # CodeDeploy en servicios con balanceador; false = rolling (demo)
    usar_fargate_spot = optional(bool, false) # solo demo
    arquitectura      = optional(string, "X86_64")
    ecs_exec          = optional(bool, false) # desactivado en produccion
  })
}

variable "seguridad" {
  description = "Opciones de seguridad"
  type = object({
    exigir_jwt             = bool                  # false SOLO en demo (la PWA aún no inicia sesión con Cognito)
    proteccion_borrado     = bool                  # RDS, balanceadores y Cognito
    permitir_usuario_clave = optional(bool, false) # USER_PASSWORD_AUTH en Cognito (pruebas con curl)
  })
}

variable "rds" {
  description = "Amazon RDS for PostgreSQL"
  type = object({
    clase                  = string
    clase_pagos            = optional(string) # null = misma clase que la compartida
    multi_az               = bool
    instancia_pagos_propia = bool # false en demo: una sola instancia con todas las bases
    almacenamiento_gb      = optional(number, 20)
    almacenamiento_max_gb  = optional(number, 100)
    retencion_backups_dias = optional(number, 7)
    snapshot_final         = optional(bool, true)
  })
}

variable "redis" {
  description = "Amazon ElastiCache for Redis"
  type = object({
    tipo_nodo                = string
    replicas                 = number
    retencion_snapshots_dias = optional(number, 7)
  })
}

variable "mq" {
  description = "Amazon MQ for RabbitMQ"
  type = object({
    tipo_instancia = string
    modo           = string # SINGLE_INSTANCE o CLUSTER_MULTI_AZ
    version_motor  = optional(string, "3.13")
  })
}

variable "opensearch" {
  description = "Amazon OpenSearch Service"
  type = object({
    tipo_instancia = string
    nodos_datos    = number
    maestros       = optional(number, 0)
    tipo_maestro   = optional(string)
    volumen_gb     = optional(number, 20)
  })
}

variable "servicios" {
  description = "Tamaño y tareas de cada unidad de ejecución (claves = nombres de 10.4)"
  type = map(object({
    cpu     = number
    memoria = number
    min     = optional(number, 1)
    max     = optional(number, 1)
  }))
}

variable "funciones" {
  description = "Adaptadores y modelos"
  type = object({
    modelo_lenguaje              = string # simulado | bedrock
    generador_embeddings         = string # simulado | bedrock
    asistente_habilitado         = optional(bool, true)
    bedrock_modelo_id            = optional(string, "anthropic.claude-opus-5-5")
    bedrock_embeddings_modelo_id = optional(string, "amazon.titan-embed-text-v2:0")
    pasarela_adaptador           = optional(string, "simulada")
    whatsapp_modo                = optional(string, "simulado")
    correo_modo                  = optional(string, "simulado")
  })
}

variable "imagenes" {
  description = "Digest de cada imagen (nombre de repositorio => sha256:...). Lo genera scripts/publicar-imagenes.sh."
  type        = map(string)
  default     = {}
}

variable "dias_retencion_logs" {
  description = "Retención de logs en CloudWatch (30 días según 5.3)"
  type        = number
  default     = 30
}

variable "correos_alertas" {
  description = "Correos suscritos al tema SNS de alertas"
  type        = list(string)
  default     = []
}

variable "repositorio_github" {
  description = "Repositorio de GitHub (organizacion/nombre) autorizado a desplegar por OIDC"
  type        = string
  default     = null
}

variable "oidc_github_arn" {
  description = "ARN del proveedor OIDC de GitHub (salida de bootstrap/). null = no crea el rol de CI/CD."
  type        = string
  default     = null
}

variable "urls_locales" {
  description = "Orígenes de desarrollo permitidos en CORS y en Cognito"
  type        = list(string)
  default     = ["http://localhost:5173", "http://localhost:5174"]
}
