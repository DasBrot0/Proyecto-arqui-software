# produccion: la topología de 10.4 (2 zonas, NAT por zona, todo Multi-AZ, blue/green).
# Costo aproximado: ~4.5 USD/h en sa-east-1 (ver docs/despliegue/cuenta-y-costos.md).
# Levántalo solo unas horas para la demo final y destrúyelo después.
entorno = "produccion"

red = {
  cantidad_zonas  = 2
  nat_por_zona    = true
  registros_flujo = true
}

despliegue = {
  blue_green        = true # CodeDeploy: canary 10% 5 min (ALB) / AllAtOnce (NLB)
  usar_fargate_spot = false
  arquitectura      = "X86_64"
  ecs_exec          = false
}

seguridad = {
  exigir_jwt             = true
  proteccion_borrado     = true # desactívala (false + apply) antes de terraform destroy
  permitir_usuario_clave = false
}

rds = {
  clase                  = "db.m6g.large"
  multi_az               = true
  instancia_pagos_propia = true
  almacenamiento_gb      = 50
  almacenamiento_max_gb  = 200
  retencion_backups_dias = 7
  snapshot_final         = true
}

redis = {
  tipo_nodo                = "cache.m6g.large"
  replicas                 = 1
  retencion_snapshots_dias = 7
}

mq = {
  tipo_instancia = "mq.m7g.large"
  modo           = "CLUSTER_MULTI_AZ"
}

opensearch = {
  tipo_instancia = "m6g.large.search"
  nodos_datos    = 2
  maestros       = 3
  tipo_maestro   = "m6g.large.search"
  volumen_gb     = 50
}

# Tareas: mínimo = 1 por zona (x2) en los servicios con balanceador; máximo según 10.4
servicios = {
  "svc-pedidos"          = { cpu = 512, memoria = 1024, min = 2, max = 6 }
  "svc-notificaciones"   = { cpu = 512, memoria = 1024, min = 1, max = 3 }
  "svc-vendedores"       = { cpu = 512, memoria = 1024, min = 2, max = 2 }
  "svc-catalogo"         = { cpu = 512, memoria = 1024, min = 2, max = 8 }
  "svc-catalogo-worker"  = { cpu = 512, memoria = 1024, min = 1, max = 2 }
  "svc-busqueda"         = { cpu = 512, memoria = 1024, min = 2, max = 12 }
  "svc-logistica"        = { cpu = 512, memoria = 1024, min = 2, max = 2 }
  "logistica-importador" = { cpu = 512, memoria = 1024 }
  "svc-pagos"            = { cpu = 512, memoria = 1024, min = 2, max = 6 }
  "pagos-procesos"       = { cpu = 512, memoria = 1024 }
  "svc-asistente"        = { cpu = 512, memoria = 1024, min = 2, max = 4 }
  "catalogo-mcp"         = { cpu = 256, memoria = 512, min = 2, max = 2 }
  "svc-tiempo-real"      = { cpu = 256, memoria = 512, min = 2, max = 4 }
}

funciones = {
  modelo_lenguaje      = "bedrock"
  generador_embeddings = "bedrock"
  asistente_habilitado = true
  # Si el modelo no está en sa-east-1, usa el ID del perfil de inferencia (p. ej. con prefijo global.)
  # que muestre: aws bedrock list-inference-profiles --region sa-east-1
  bedrock_modelo_id            = "anthropic.claude-opus-5-5"
  bedrock_embeddings_modelo_id = "amazon.titan-embed-text-v2:0"
  pasarela_adaptador           = "simulada" # mercadopago cuando haya credenciales reales
  whatsapp_modo                = "simulado"
  correo_modo                  = "simulado"
}

correos_alertas = []
# repositorio_github = "organizacion/arqui262-grupo5-codigo"
# oidc_github_arn    = "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com"
