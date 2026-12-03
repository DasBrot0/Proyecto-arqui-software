# staging: misma topología que produccion (2 zonas, NAT por zona, Multi-AZ, blue/green)
# con tamaños menores y menos tareas máximas. Sirve para pruebas de carga y de despliegue.
entorno  = "staging"
cidr_vpc = "10.30.0.0/16"

red = {
  cantidad_zonas = 2
  nat_por_zona   = true
}

despliegue = {
  blue_green        = true
  usar_fargate_spot = false
  arquitectura      = "X86_64"
  ecs_exec          = true # permitido fuera de produccion para depurar
}

seguridad = {
  exigir_jwt             = true
  proteccion_borrado     = false
  permitir_usuario_clave = true # smoke tests con curl
}

rds = {
  clase                  = "db.t4g.medium"
  multi_az               = true
  instancia_pagos_propia = true
  retencion_backups_dias = 1
  snapshot_final         = false
}

redis = {
  tipo_nodo                = "cache.t4g.small"
  replicas                 = 1
  retencion_snapshots_dias = 1
}

# El clúster de RabbitMQ exige mq.m5.large o mq.m7g.medium como mínimo
mq = {
  tipo_instancia = "mq.m7g.medium"
  modo           = "CLUSTER_MULTI_AZ"
}

opensearch = {
  tipo_instancia = "t3.medium.search"
  nodos_datos    = 2
  maestros       = 3
  tipo_maestro   = "m6g.large.search"
  volumen_gb     = 20
}

servicios = {
  "svc-pedidos"          = { cpu = 256, memoria = 512, min = 2, max = 3 }
  "svc-notificaciones"   = { cpu = 512, memoria = 1024, min = 1, max = 2 }
  "svc-vendedores"       = { cpu = 256, memoria = 512, min = 2, max = 2 }
  "svc-catalogo"         = { cpu = 256, memoria = 512, min = 2, max = 4 }
  "svc-catalogo-worker"  = { cpu = 256, memoria = 512, min = 1, max = 1 }
  "svc-busqueda"         = { cpu = 512, memoria = 1024, min = 2, max = 6 }
  "svc-logistica"        = { cpu = 256, memoria = 512, min = 2, max = 2 }
  "logistica-importador" = { cpu = 256, memoria = 512 }
  "svc-pagos"            = { cpu = 256, memoria = 512, min = 2, max = 3 }
  "pagos-procesos"       = { cpu = 256, memoria = 512 }
  "svc-asistente"        = { cpu = 256, memoria = 512, min = 2, max = 2 }
  "catalogo-mcp"         = { cpu = 256, memoria = 512, min = 2, max = 2 }
  "svc-tiempo-real"      = { cpu = 256, memoria = 512, min = 2, max = 2 }
}

funciones = {
  modelo_lenguaje              = "bedrock"
  generador_embeddings         = "bedrock"
  asistente_habilitado         = true
  bedrock_modelo_id            = "anthropic.claude-opus-5-5"
  bedrock_embeddings_modelo_id = "amazon.titan-embed-text-v2:0"
  pasarela_adaptador           = "simulada"
  whatsapp_modo                = "simulado"
  correo_modo                  = "simulado"
}

dias_retencion_logs = 14
correos_alertas     = []
# repositorio_github = "organizacion/arqui262-grupo5-codigo"
# oidc_github_arn    = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
