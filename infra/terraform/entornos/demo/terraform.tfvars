# demo (10.4, sección Entornos): mostrar el sistema completo unas horas dentro de los créditos
# y destruirlo después con terraform destroy. Costo aproximado: ~0.55 USD/h en sa-east-1.
#
# - 1 zona y sin NAT Gateway: los servicios de AWS se alcanzan por endpoints de VPC y los
#   terceros quedan con sus adaptadores simulados.
# - svc-tiempo-real corre en la subred pública con IP pública (solo él), sin entrada desde
#   Internet, para llamar a POST @connections (no se alcanza por endpoint de VPC).
# - Instancias pequeñas, una sola instancia de cada almacén, 1 tarea por servicio.
# - Despliegue rolling de ECS (sin blue/green) y modelo de lenguaje simulado.
# - NO cumple los escenarios de disponibilidad ni de rendimiento: solo demuestra funcionalidad.
entorno  = "demo"
cidr_vpc = "10.40.0.0/16"

red = {
  cantidad_zonas                = 1
  nat_por_zona                  = false
  tiempo_real_en_subred_publica = true
}

despliegue = {
  blue_green        = false # rolling
  usar_fargate_spot = true  # ~70% más barato; una tarea puede interrumpirse (aceptable en demo)
  arquitectura      = "X86_64"
  ecs_exec          = true
}

seguridad = {
  # La PWA todavía envía X-Usuario-Id en lugar del JWT de Cognito: en demo el API Gateway no
  # exige el token para que la web funcione. NUNCA usar false en staging ni en produccion.
  exigir_jwt             = false
  proteccion_borrado     = false
  permitir_usuario_clave = true
}

rds = {
  clase                  = "db.t4g.micro"
  multi_az               = false
  instancia_pagos_propia = false # una sola instancia con las 5 bases lógicas
  almacenamiento_gb      = 20
  almacenamiento_max_gb  = 20
  retencion_backups_dias = 1
  snapshot_final         = false # destroy sin snapshot: no deja costos
}

redis = {
  tipo_nodo                = "cache.t4g.micro"
  replicas                 = 0
  retencion_snapshots_dias = 0
}

# mq.t3.micro ya no se puede crear en brokers nuevos: el más pequeño es mq.m7g.medium
mq = {
  tipo_instancia = "mq.m7g.medium"
  modo           = "SINGLE_INSTANCE"
}

opensearch = {
  tipo_instancia = "t3.small.search"
  nodos_datos    = 1
  volumen_gb     = 10
}

# 1 tarea por servicio
servicios = {
  "svc-pedidos"          = { cpu = 256, memoria = 512 }
  "svc-notificaciones"   = { cpu = 512, memoria = 1024 } # worker + ambassador
  "svc-vendedores"       = { cpu = 256, memoria = 512 }
  "svc-catalogo"         = { cpu = 256, memoria = 512 }
  "svc-catalogo-worker"  = { cpu = 256, memoria = 512 }
  "svc-busqueda"         = { cpu = 256, memoria = 512 }
  "svc-logistica"        = { cpu = 256, memoria = 512 }
  "logistica-importador" = { cpu = 256, memoria = 512 }
  "svc-pagos"            = { cpu = 256, memoria = 512 }
  "pagos-procesos"       = { cpu = 256, memoria = 512 }
  "svc-asistente"        = { cpu = 256, memoria = 512 }
  "catalogo-mcp"         = { cpu = 256, memoria = 512 }
  "svc-tiempo-real"      = { cpu = 256, memoria = 512 }
}

funciones = {
  modelo_lenguaje      = "simulado" # cámbialo a bedrock solo si habilitaste el modelo (docs/despliegue/bedrock.md)
  generador_embeddings = "simulado"
  asistente_habilitado = true
  pasarela_adaptador   = "simulada"
  whatsapp_modo        = "simulado"
  correo_modo          = "simulado"
}

dias_retencion_logs = 7
correos_alertas     = []
# repositorio_github = "organizacion/arqui262-grupo5-codigo"
# oidc_github_arn    = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
