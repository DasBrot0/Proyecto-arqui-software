# Módulo plataforma: compone toda la infraestructura de Qhatu (vista de despliegue de 10.4).
# Los tres entornos llaman a este módulo; la diferencia entre ellos es solo de variables.

data "aws_caller_identity" "actual" {}
data "aws_region" "actual" {}
data "aws_partition" "actual" {}

locals {
  nombre    = "qhatu-${var.entorno}"
  cuenta    = data.aws_caller_identity.actual.account_id
  region    = data.aws_region.actual.region
  particion = data.aws_partition.actual.partition

  # Una imagen por Dockerfile del monorepo (10.2)
  imagenes = [
    "svc-pedidos", "svc-notificaciones", "notificaciones-ambassador", "svc-vendedores",
    "svc-catalogo", "svc-busqueda", "svc-logistica", "svc-pagos",
    "svc-asistente", "catalogo-mcp", "svc-tiempo-real",
  ]
}

# --- Cifrado (KMS) ---

data "aws_iam_policy_document" "kms" {
  statement {
    sid       = "AdministracionDeLaCuenta"
    actions   = ["kms:*"]
    resources = ["*"]
    principals {
      type        = "AWS"
      identifiers = ["arn:${local.particion}:iam::${local.cuenta}:root"]
    }
  }
  statement {
    sid       = "CloudWatchLogs"
    actions   = ["kms:Encrypt*", "kms:Decrypt*", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:Describe*"]
    resources = ["*"]
    principals {
      type        = "Service"
      identifiers = ["logs.${local.region}.amazonaws.com"]
    }
    condition {
      test     = "ArnLike"
      variable = "kms:EncryptionContext:aws:logs:arn"
      values   = ["arn:${local.particion}:logs:${local.region}:${local.cuenta}:log-group:*"]
    }
  }
  statement {
    sid       = "PublicarAlertasEnSNS"
    actions   = ["kms:Decrypt", "kms:GenerateDataKey*"]
    resources = ["*"]
    principals {
      type        = "Service"
      identifiers = ["cloudwatch.amazonaws.com", "events.rds.amazonaws.com", "elasticache.amazonaws.com"]
    }
  }
}

resource "aws_kms_key" "principal" {
  description             = "Qhatu ${var.entorno}: secretos, logs, RDS, ElastiCache, MQ, OpenSearch, ECR y S3"
  enable_key_rotation     = true
  deletion_window_in_days = var.seguridad.proteccion_borrado ? 30 : 7
  policy                  = data.aws_iam_policy_document.kms.json
}

resource "aws_kms_alias" "principal" {
  name          = "alias/${local.nombre}"
  target_key_id = aws_kms_key.principal.key_id
}

# --- Red ---

module "red" {
  source              = "../red"
  nombre              = local.nombre
  cidr_vpc            = var.cidr_vpc
  cantidad_zonas      = var.red.cantidad_zonas
  nat_por_zona        = var.red.nat_por_zona
  registros_flujo     = var.red.registros_flujo
  dias_retencion_logs = var.dias_retencion_logs
  kms_key_arn         = aws_kms_key.principal.arn
  # Sin NAT, ECS Exec necesita el endpoint de ssmmessages
  endpoints_interfaz = concat(
    ["ecr.api", "ecr.dkr", "logs", "secretsmanager", "bedrock-runtime"],
    var.despliegue.ecs_exec && !var.red.nat_por_zona ? ["ssmmessages"] : [],
  )
}

# --- Registro de imágenes ---

module "ecr" {
  source              = "../ecr"
  prefijo             = local.nombre
  imagenes            = local.imagenes
  kms_key_arn         = aws_kms_key.principal.arn
  borrar_con_imagenes = !var.seguridad.proteccion_borrado
}

# --- Observabilidad (tema SNS de alertas) ---

module "observabilidad" {
  source             = "../observabilidad"
  nombre             = local.nombre
  kms_key_arn        = aws_kms_key.principal.arn
  correos            = var.correos_alertas
  log_group_pagos    = module.servicio["svc-pagos"].log_group
  rds_instancias     = concat([module.bd_compartida.identificador], [for m in module.bd_pagos : m.identificador])
  broker_mq          = module.mensajeria.nombre_broker
  dominio_opensearch = local.nombre
  cuenta             = local.cuenta
}

# --- Datos (subredes aisladas) ---

locals {
  bases_compartida = var.rds.instancia_pagos_propia ? ["pedidos", "vendedores", "catalogo", "logistica"] : ["pedidos", "vendedores", "catalogo", "logistica", "pagos"]
}

module "bd_compartida" {
  source                 = "../base-datos"
  identificador          = "${local.nombre}-compartida"
  clase_instancia        = var.rds.clase
  bases                  = local.bases_compartida
  multi_az               = var.rds.multi_az
  zona                   = module.red.zonas[0]
  almacenamiento_gb      = var.rds.almacenamiento_gb
  almacenamiento_max_gb  = var.rds.almacenamiento_max_gb
  retencion_backups_dias = var.rds.retencion_backups_dias
  proteccion_borrado     = var.seguridad.proteccion_borrado
  snapshot_final         = var.rds.snapshot_final
  vpc_id                 = module.red.vpc_id
  subredes_aisladas      = module.red.subredes_aisladas
  kms_key_arn            = aws_kms_key.principal.arn
  sns_arn                = module.observabilidad.sns_arn
  dias_retencion_logs    = var.dias_retencion_logs
}

# Instancia propia de pagos (ADR-PAG-04): aísla la base con dinero de las demás
module "bd_pagos" {
  source                 = "../base-datos"
  count                  = var.rds.instancia_pagos_propia ? 1 : 0
  identificador          = "${local.nombre}-pagos"
  clase_instancia        = coalesce(var.rds.clase_pagos, var.rds.clase)
  bases                  = ["pagos"]
  multi_az               = var.rds.multi_az
  zona                   = module.red.zonas[0]
  almacenamiento_gb      = var.rds.almacenamiento_gb
  almacenamiento_max_gb  = var.rds.almacenamiento_max_gb
  retencion_backups_dias = var.rds.retencion_backups_dias
  proteccion_borrado     = var.seguridad.proteccion_borrado
  snapshot_final         = var.rds.snapshot_final
  vpc_id                 = module.red.vpc_id
  subredes_aisladas      = module.red.subredes_aisladas
  kms_key_arn            = aws_kms_key.principal.arn
  sns_arn                = module.observabilidad.sns_arn
  dias_retencion_logs    = var.dias_retencion_logs
}

module "cache" {
  source                   = "../cache"
  identificador            = local.nombre
  tipo_nodo                = var.redis.tipo_nodo
  replicas                 = var.redis.replicas
  zona                     = module.red.zonas[0]
  retencion_snapshots_dias = var.redis.retencion_snapshots_dias
  vpc_id                   = module.red.vpc_id
  subredes_aisladas        = module.red.subredes_aisladas
  kms_key_arn              = aws_kms_key.principal.arn
  sns_arn                  = module.observabilidad.sns_arn
}

module "mensajeria" {
  source            = "../mensajeria"
  nombre            = local.nombre
  tipo_instancia    = var.mq.tipo_instancia
  modo              = var.mq.modo
  version_motor     = var.mq.version_motor
  vpc_id            = module.red.vpc_id
  subredes_aisladas = module.red.subredes_aisladas
  kms_key_arn       = aws_kms_key.principal.arn
}

module "busqueda" {
  source             = "../busqueda"
  nombre_dominio     = local.nombre
  tipo_instancia     = var.opensearch.tipo_instancia
  cantidad_nodos     = var.opensearch.nodos_datos
  maestros_dedicados = var.opensearch.maestros
  tipo_maestro       = var.opensearch.tipo_maestro
  volumen_gb         = var.opensearch.volumen_gb
  vpc_id             = module.red.vpc_id
  subredes_aisladas  = module.red.subredes_aisladas
  kms_key_arn        = aws_kms_key.principal.arn
}

module "almacenamiento" {
  source             = "../almacenamiento"
  nombre             = local.nombre
  sufijo             = local.cuenta
  kms_key_arn        = aws_kms_key.principal.arn
  borrar_con_objetos = !var.seguridad.proteccion_borrado
}

# --- Secretos ---

module "secretos" {
  source            = "../secretos"
  nombre            = local.nombre
  kms_key_arn       = aws_kms_key.principal.arn
  rabbitmq_url      = module.mensajeria.url
  redis_url         = module.cache.url
  dias_recuperacion = var.seguridad.proteccion_borrado ? 7 : 0
}

locals {
  secretos_bd = merge(
    module.bd_compartida.secretos_bases,
    try(module.bd_pagos[0].secretos_bases, {}),
  )
  secretos_maestros = concat([module.bd_compartida.secreto_maestro_arn], [for m in module.bd_pagos : m.secreto_maestro_arn])
  todos_los_secretos = concat(
    values(module.secretos.arns),
    values(local.secretos_bd),
    local.secretos_maestros,
  )
}

# --- Identidad y entrada ---

module "identidad" {
  source = "../identidad"
  nombre = local.nombre
  urls_retorno = {
    web        = concat([module.almacenamiento.urls["web"]], var.urls_locales)
    backoffice = concat([module.almacenamiento.urls["backoffice"]], var.urls_locales)
  }
  permitir_usuario_clave = var.seguridad.permitir_usuario_clave
  proteccion_borrado     = var.seguridad.proteccion_borrado
}

module "balanceo" {
  source             = "../balanceo"
  nombre             = local.nombre
  vpc_id             = module.red.vpc_id
  cidr_vpc           = module.red.cidr_vpc
  subredes_privadas  = module.red.subredes_privadas_balanceo
  proteccion_borrado = var.seguridad.proteccion_borrado
}

module "api_websocket" {
  source              = "../api-websocket"
  nombre              = local.nombre
  etapa               = var.entorno
  vpc_link_id         = module.balanceo.vpc_link_websocket_id
  nlb_dns             = module.balanceo.nlb_dns
  kms_key_arn         = aws_kms_key.principal.arn
  dias_retencion_logs = var.dias_retencion_logs
}

module "api_http" {
  source              = "../api-http"
  nombre              = local.nombre
  vpc_link_id         = module.balanceo.vpc_link_http_id
  integraciones       = { for s in keys(local.rutas_por_servicio) : s => module.servicio[s].listener_prod_arn }
  rutas               = local.rutas_http
  exigir_jwt          = var.seguridad.exigir_jwt
  emisor_jwt          = module.identidad.emisor
  audiencias_jwt      = values(module.identidad.clientes)
  origenes_cors       = concat(values(module.almacenamiento.urls), var.urls_locales)
  kms_key_arn         = aws_kms_key.principal.arn
  dias_retencion_logs = var.dias_retencion_logs
}

# --- Cómputo ---

module "cluster" {
  source            = "../cluster-ecs"
  nombre            = local.nombre
  kms_key_arn       = aws_kms_key.principal.arn
  secretos_arns     = local.todos_los_secretos
  usar_fargate_spot = var.despliegue.usar_fargate_spot
}

module "servicio" {
  source   = "../servicio-ecs"
  for_each = local.unidades

  nombre            = each.key
  prefijo           = local.nombre
  cluster_id        = module.cluster.cluster_id
  cluster_nombre    = module.cluster.cluster_nombre
  rol_ejecucion_arn = module.cluster.rol_ejecucion_arn
  imagen            = local.uri_imagen[each.value.imagen]
  comando           = each.value.comando
  cpu               = var.servicios[each.key].cpu
  memoria           = var.servicios[each.key].memoria
  tareas_min        = var.servicios[each.key].min
  tareas_max        = var.servicios[each.key].max
  arquitectura      = var.despliegue.arquitectura
  puerto            = each.value.puerto
  ruta_salud        = each.value.ruta_salud
  comando_salud     = each.value.comando_salud
  variables         = merge(local.variables_comunes, { PORT = tostring(coalesce(each.value.puerto, 3000)) }, each.value.variables)
  secretos          = each.value.secretos
  sidecar           = each.value.sidecar

  politica_tarea_json = lookup(local.politicas, each.key, null)
  con_politica_tarea  = contains(keys(local.politicas), each.key)

  vpc_id                  = module.red.vpc_id
  cidr_vpc                = module.red.cidr_vpc
  subredes                = each.value.ip_publica ? module.red.subredes_publicas : module.red.subredes_privadas
  ip_publica              = each.value.ip_publica
  grupos_seguridad_extra  = [for a in each.value.accesos : local.grupos_acceso[a]]
  puertos_salida_internet = each.value.puertos_salida

  balanceador = each.value.balanceador == "alb" ? {
    tipo          = "alb"
    lb_arn        = module.balanceo.alb_arn
    lb_arn_suffix = module.balanceo.alb_arn_suffix
    sg_id         = module.balanceo.alb_sg_id
    puerto_prod   = local.puertos_alb[each.key]
    puerto_prueba = local.puertos_alb[each.key] + 1000
    } : each.value.balanceador == "nlb" ? {
    tipo          = "nlb"
    lb_arn        = module.balanceo.nlb_arn
    lb_arn_suffix = null
    sg_id         = module.balanceo.nlb_sg_id
    puerto_prod   = 80
    puerto_prueba = 8080
  } : null

  blue_green          = var.despliegue.blue_green
  rol_codedeploy_arn  = module.cluster.rol_codedeploy_arn
  crear_servicio      = each.value.crear_servicio
  programaciones      = each.value.programaciones
  escalado_cola       = each.value.escalado_cola
  proveedor_capacidad = var.despliegue.usar_fargate_spot ? "FARGATE_SPOT" : "FARGATE"
  ecs_exec            = var.despliegue.ecs_exec
  kms_key_arn         = aws_kms_key.principal.arn
  dias_retencion_logs = var.dias_retencion_logs

  alarmas = each.value.balanceador == "alb" ? {
    sns_arn               = module.observabilidad.sns_arn
    latencia_p95_maxima_s = each.value.latencia_p95
  } : null
}

# Inicializador de bases: crea el usuario y la base de cada módulo con el usuario maestro.
# Tarea de una sola ejecución (aws ecs run-task, ver docs/despliegue/primer-despliegue.md).
module "inicializador_bd" {
  source   = "../servicio-ecs"
  for_each = local.instancias_bd

  nombre            = "inicializador-bd-${each.key}"
  prefijo           = local.nombre
  cluster_id        = module.cluster.cluster_id
  cluster_nombre    = module.cluster.cluster_nombre
  rol_ejecucion_arn = module.cluster.rol_ejecucion_arn
  # Imagen pública de postgres a través de la caché de ECR (funciona sin NAT por los endpoints)
  imagen         = "${local.cuenta}.dkr.ecr.${local.region}.amazonaws.com/${module.ecr.prefijo_cache_publico}/docker/library/postgres:16-alpine"
  usuario        = "70:70" # usuario postgres de la imagen alpine
  comando        = ["sh", "-c", local.script_inicializador]
  cpu            = 256
  memoria        = 512
  arquitectura   = var.despliegue.arquitectura
  puerto         = null
  ruta_salud     = null
  crear_servicio = false
  variables = {
    PGHOST     = each.value.direccion
    PGPORT     = tostring(each.value.puerto)
    PGDATABASE = "postgres"
    PGSSLMODE  = "require"
    BASES      = join(" ", each.value.bases)
  }
  secretos = merge(
    {
      PGUSER     = "${each.value.secreto_maestro}:username::"
      PGPASSWORD = "${each.value.secreto_maestro}:password::"
    },
    { for b in each.value.bases : "CLAVE_${upper(b)}" => "${local.secretos_bd[b]}:clave::" },
  )
  vpc_id                  = module.red.vpc_id
  cidr_vpc                = module.red.cidr_vpc
  subredes                = module.red.subredes_privadas
  grupos_seguridad_extra  = [each.value.sg_acceso]
  puertos_salida_internet = []
  kms_key_arn             = aws_kms_key.principal.arn
  dias_retencion_logs     = var.dias_retencion_logs
}

locals {
  instancias_bd = merge(
    {
      compartida = {
        direccion       = module.bd_compartida.direccion
        puerto          = module.bd_compartida.puerto
        bases           = module.bd_compartida.bases
        secreto_maestro = module.bd_compartida.secreto_maestro_arn
        sg_acceso       = module.bd_compartida.sg_acceso_id
      }
    },
    var.rds.instancia_pagos_propia ? {
      pagos = {
        direccion       = module.bd_pagos[0].direccion
        puerto          = module.bd_pagos[0].puerto
        bases           = module.bd_pagos[0].bases
        secreto_maestro = module.bd_pagos[0].secreto_maestro_arn
        sg_acceso       = module.bd_pagos[0].sg_acceso_id
      }
    } : {},
  )

  # Idempotente: se puede ejecutar varias veces (crea o actualiza la clave del usuario)
  script_inicializador = <<-EOT
    set -eu
    for b in $BASES; do
      clave=$(printenv "CLAVE_$(echo "$b" | tr '[:lower:]' '[:upper:]')")
      psql -v ON_ERROR_STOP=1 -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$b') THEN CREATE ROLE $b LOGIN PASSWORD '$clave'; ELSE ALTER ROLE $b WITH LOGIN PASSWORD '$clave'; END IF; END \$\$;"
      psql -v ON_ERROR_STOP=1 -c "GRANT $b TO CURRENT_USER;" || true
      if ! psql -tAc "SELECT 1 FROM pg_database WHERE datname = '$b'" | grep -q 1; then
        psql -v ON_ERROR_STOP=1 -c "CREATE DATABASE $b OWNER $b;"
      fi
      psql -v ON_ERROR_STOP=1 -c "REVOKE ALL ON DATABASE $b FROM PUBLIC; GRANT ALL ON DATABASE $b TO $b;"
      echo "Base $b lista"
    done
  EOT
}
