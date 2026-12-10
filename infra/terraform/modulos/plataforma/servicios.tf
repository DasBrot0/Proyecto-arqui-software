# Catálogo de unidades de ejecución (tabla "Asignación de contenedores a tareas ECS" de 10.4).
# Aquí vive lo que es igual en todos los entornos (imagen, comando, puertos, variables, secretos,
# permisos); el tamaño y la cantidad de tareas vienen de var.servicios (terraform.tfvars).

locals {
  alb = "http://${module.balanceo.alb_dns}"

  # Listener de producción de cada servicio en el ALB interno (el de prueba es +1000)
  puertos_alb = {
    "svc-pedidos"    = 8001
    "svc-vendedores" = 8002
    "svc-catalogo"   = 8003
    "svc-busqueda"   = 8004
    "svc-logistica"  = 8005
    "svc-pagos"      = 8006
    "svc-asistente"  = 8007
    "catalogo-mcp"   = 8008
  }
  url = { for s, p in local.puertos_alb : s => "${local.alb}:${p}" }

  # Imagen por digest (despliegue por digest, 10.2). Sin digest aún: etiqueta "pendiente"
  # (la tarea no arranca hasta publicar la imagen; ver docs/despliegue/primer-despliegue.md).
  uri_imagen = {
    for i in local.imagenes : i => (
      contains(keys(var.imagenes), i)
      ? "${module.ecr.urls[i]}@${var.imagenes[i]}"
      : "${module.ecr.urls[i]}:pendiente"
    )
  }

  grupos_acceso = {
    rds_compartida = module.bd_compartida.sg_acceso_id
    rds_pagos      = var.rds.instancia_pagos_propia ? module.bd_pagos[0].sg_acceso_id : module.bd_compartida.sg_acceso_id
    redis          = module.cache.sg_acceso_id
    mq             = module.mensajeria.sg_acceso_id
    opensearch     = module.busqueda.sg_acceso_id
  }

  s          = module.secretos.arns
  sec_rabbit = "${local.s["compartido"]}:RABBITMQ_URL::"
  sec_redis  = "${local.s["compartido"]}:REDIS_URL::"
  sec_bd     = { for b, arn in local.secretos_bd : b => "${arn}:DATABASE_URL::" }

  variables_comunes = {
    NODE_ENV      = "production"
    AWS_REGION    = local.region
    CONTRATOS_DIR = "/app/contratos/eventos"
    ENTORNO       = var.entorno
  }

  pagos_variables = {
    PASARELA_ADAPTADOR            = var.funciones.pasarela_adaptador
    PASARELA_SIMULADA_RESULTADO   = "aprobado"
    PASARELA_SIMULADA_WEBHOOK_URL = "http://127.0.0.1:3000/v1/webhooks/pasarela"
    DIAS_PERIODO_RECLAMO          = "7"
    TASA_COMISION_POR_DEFECTO     = "0.10"
    SECRETO_PASARELA              = module.secretos.nombres["pagos-pasarela"]
  }
  pagos_secretos = {
    DATABASE_URL             = local.sec_bd["pagos"]
    RABBITMQ_URL             = local.sec_rabbit
    PASARELA_SECRETO_WEBHOOK = "${local.s["pagos-webhook"]}:PASARELA_SECRETO_WEBHOOK::"
    MERCADOPAGO_ACCESS_TOKEN = "${local.s["pagos-pasarela"]}:MERCADOPAGO_ACCESS_TOKEN::"
  }

  logistica_variables = {
    S3_BUCKET        = module.almacenamiento.buckets["couriers"]
    SECRETO_COURIERS = module.secretos.nombres["logistica-couriers"]
  }
  logistica_secretos = {
    DATABASE_URL              = local.sec_bd["logistica"]
    RABBITMQ_URL              = local.sec_rabbit
    CLAVE_MAESTRA_DATOS       = "${local.s["logistica"]}:CLAVE_MAESTRA_DATOS::"
    SECRETOS_WEBHOOK_COURIERS = "${local.s["logistica"]}:SECRETOS_WEBHOOK_COURIERS::"
  }

  catalogo_variables = {
    CARGAS_DIRECTORIO  = "/tmp/qhatu-cargas"
    S3_BUCKET          = module.almacenamiento.buckets["cargas"]
    S3_BUCKET_IMAGENES = module.almacenamiento.buckets["imagenes"]
    PORCENTAJE_FALLAS  = "0"
  }
  catalogo_secretos = {
    DATABASE_URL = local.sec_bd["catalogo"]
    RABBITMQ_URL = local.sec_rabbit
    REDIS_URL    = local.sec_redis
  }

  # Valores por defecto de cada unidad (todas con el mismo esquema)
  base_unidad = {
    comando        = null
    puerto         = 3000
    ruta_salud     = "/salud"
    balanceador    = null
    latencia_p95   = 1
    variables      = {}
    secretos       = {}
    accesos        = []
    sidecar        = null
    crear_servicio = true
    programaciones = {}
    escalado_cola  = null
    ip_publica     = false
    puertos_salida = [443]
    comando_salud  = null
  }

  unidades = {
    "svc-pedidos" = merge(local.base_unidad, {
      imagen      = "svc-pedidos"
      balanceador = "alb"
      variables = {
        CATALOGO_URL                = local.url["svc-catalogo"]
        LOGISTICA_URL               = local.url["svc-logistica"]
        PAGOS_URL                   = local.url["svc-pagos"]
        DISTRITO_ORIGEN             = "Lima"
        TARIFA_RESPALDO_POR_DEFECTO = "15.00"
      }
      secretos = {
        DATABASE_URL = local.sec_bd["pedidos"]
        RABBITMQ_URL = local.sec_rabbit
        REDIS_URL    = local.sec_redis
      }
      accesos = ["rds_compartida", "redis", "mq"]
    })

    # Worker + sidecar Ambassador en una misma tarea (red awsvpc compartida: localhost:9100)
    "svc-notificaciones" = merge(local.base_unidad, {
      imagen = "svc-notificaciones"
      variables = {
        PEDIDOS_URL    = local.url["svc-pedidos"]
        AMBASSADOR_URL = "http://localhost:9100"
      }
      secretos = {
        DATABASE_URL = local.sec_bd["pedidos"] # esquema notificaciones dentro de la base pedidos
        RABBITMQ_URL = local.sec_rabbit
      }
      accesos       = ["rds_compartida", "mq"]
      escalado_cola = { broker = module.mensajeria.nombre_broker, cola = "notificaciones.transaccional", mensajes_meta = 100 }
      sidecar = {
        nombre = "notificaciones-ambassador"
        imagen = local.uri_imagen["notificaciones-ambassador"]
        puerto = 9100
        variables = {
          PORT          = "9100"
          NODE_ENV      = "production"
          WHATSAPP_MODO = var.funciones.whatsapp_modo
          CORREO_MODO   = var.funciones.correo_modo
          SES_REMITENTE = "notificaciones@qhatu.pe"
        }
        # Las credenciales de mensajería solo las ve el ambassador (no el worker)
        secretos = {
          WHATSAPP_API_URL = "${local.s["mensajeria"]}:WHATSAPP_API_URL::"
          WHATSAPP_TOKEN   = "${local.s["mensajeria"]}:WHATSAPP_TOKEN::"
          CORREO_API_URL   = "${local.s["mensajeria"]}:CORREO_API_URL::"
          CORREO_TOKEN     = "${local.s["mensajeria"]}:CORREO_TOKEN::"
        }
      }
    })

    "svc-vendedores" = merge(local.base_unidad, {
      imagen      = "svc-vendedores"
      balanceador = "alb"
      variables = {
        DIAS_PERIODO_RECLAMO = "7"
        S3_BUCKET            = module.almacenamiento.buckets["evidencias"]
      }
      secretos = {
        DATABASE_URL             = local.sec_bd["vendedores"]
        RABBITMQ_URL             = local.sec_rabbit
        REDIS_URL                = local.sec_redis
        CLAVE_MAESTRA_DOCUMENTOS = "${local.s["vendedores"]}:CLAVE_MAESTRA_DOCUMENTOS::"
      }
      accesos = ["rds_compartida", "redis", "mq"]
    })

    "svc-catalogo" = merge(local.base_unidad, {
      imagen       = "svc-catalogo"
      balanceador  = "alb"
      latencia_p95 = 0.5 # ADR-TAC-CAT-02
      variables    = local.catalogo_variables
      secretos     = local.catalogo_secretos
      accesos      = ["rds_compartida", "redis", "mq"]
    })

    # Cargas masivas (pipe-and-filter): misma imagen, otro comando, sin balanceador
    "svc-catalogo-worker" = merge(local.base_unidad, {
      imagen     = "svc-catalogo"
      comando    = ["node", "dist/worker.js"]
      puerto     = null
      ruta_salud = null
      # Mismo HEALTHCHECK de la imagen: el worker (sin HTTP) renueva un latido en /tmp
      comando_salud = [
        "CMD", "node", "-e",
        "const f='/tmp/qhatu-worker-latido',fs=require('fs');process.exit(fs.existsSync(f)&&Date.now()-fs.statSync(f).mtimeMs<120000?0:1)",
      ]
      variables = local.catalogo_variables
      secretos  = local.catalogo_secretos
      accesos   = ["rds_compartida", "redis", "mq"]
    })

    "svc-busqueda" = merge(local.base_unidad, {
      imagen      = "svc-busqueda"
      balanceador = "alb"
      variables = {
        OPENSEARCH_URL               = module.busqueda.endpoint
        CATALOGO_URL                 = local.url["svc-catalogo"]
        GENERADOR_EMBEDDINGS         = var.funciones.generador_embeddings
        BEDROCK_EMBEDDINGS_MODELO_ID = var.funciones.bedrock_embeddings_modelo_id
      }
      # REDIS_URL: copia de los resultados para la degradación en cascada (ESC-CAT-01, docs/busqueda)
      secretos = { RABBITMQ_URL = local.sec_rabbit, REDIS_URL = local.sec_redis }
      accesos  = ["mq", "opensearch", "redis"]
    })

    "svc-logistica" = merge(local.base_unidad, {
      imagen      = "svc-logistica"
      balanceador = "alb"
      variables   = local.logistica_variables
      secretos    = local.logistica_secretos
      accesos     = ["rds_compartida", "mq"]
    })

    # Tarea programada diaria (ADR-LOG-04): descarga por SFTP los archivos de los couriers
    "logistica-importador" = merge(local.base_unidad, {
      imagen         = "svc-logistica"
      puerto         = null
      ruta_salud     = null
      crear_servicio = false
      variables      = merge(local.logistica_variables, { IMPORTADOR_DIRECTORIO = "/tmp/archivos-couriers" })
      secretos       = local.logistica_secretos
      accesos        = ["rds_compartida", "mq"]
      puertos_salida = [443, 22]
      programaciones = {
        diario = { expresion = "cron(0 5 * * ? *)", comando = ["node", "dist/importador.js"] }
      }
    })

    "svc-pagos" = merge(local.base_unidad, {
      imagen      = "svc-pagos"
      balanceador = "alb"
      variables   = local.pagos_variables
      secretos    = local.pagos_secretos
      accesos     = ["rds_pagos", "mq"]
    })

    # Procesos por lotes de pagos (ADR-PAG-04): misma imagen, un comando por proceso
    "pagos-procesos" = merge(local.base_unidad, {
      imagen         = "svc-pagos"
      puerto         = null
      ruta_salud     = null
      crear_servicio = false
      variables      = local.pagos_variables
      secretos       = local.pagos_secretos
      accesos        = ["rds_pagos", "mq"]
      programaciones = {
        liberacion   = { expresion = "cron(0 * * * ? *)", comando = ["node", "dist/procesos/liberacion.js"] }
        conciliacion = { expresion = "cron(0 3 * * ? *)", comando = ["node", "dist/procesos/conciliacion.js"] }
        liquidacion  = { expresion = "cron(0 2 ? * MON *)", comando = ["node", "dist/procesos/liquidacion.js"] }
        facturacion  = { expresion = "cron(30 2 ? * MON *)", comando = ["node", "dist/procesos/facturacion.js"] }
      }
    })

    "svc-asistente" = merge(local.base_unidad, {
      imagen       = "svc-asistente"
      balanceador  = "alb"
      latencia_p95 = 8 # ESC-ASI-04: avisa al responsable si el p95 supera 8 s
      variables = {
        MODELO_LENGUAJE      = var.funciones.modelo_lenguaje
        BEDROCK_MODELO_ID    = var.funciones.bedrock_modelo_id
        ASISTENTE_HABILITADO = tostring(var.funciones.asistente_habilitado)
        CATALOGO_MCP_URL     = "${local.url["catalogo-mcp"]}/mcp"
        CATALOGO_URL         = local.url["svc-catalogo"]
      }
      secretos = { REDIS_URL = local.sec_redis }
      accesos  = ["redis"]
    })

    # Servidor MCP solo interno: listener propio del ALB, no publicado en el API Gateway
    "catalogo-mcp" = merge(local.base_unidad, {
      imagen      = "catalogo-mcp"
      puerto      = 9200
      balanceador = "alb"
      variables = {
        BUSQUEDA_URL = local.url["svc-busqueda"]
        CATALOGO_URL = local.url["svc-catalogo"]
      }
    })

    # Avisos en vivo: detrás del NLB de la WebSocket API; envía con POST @connections (NAT o IP pública)
    "svc-tiempo-real" = merge(local.base_unidad, {
      imagen      = "svc-tiempo-real"
      balanceador = "nlb"
      ip_publica  = var.red.tiempo_real_en_subred_publica
      variables = {
        CANAL_TIEMPO_REAL         = "apigateway"
        APIGW_ENDPOINT_CONEXIONES = module.api_websocket.endpoint_conexiones
        COGNITO_USER_POOL_ID      = module.identidad.user_pool_id
        COGNITO_CLIENT_ID         = module.identidad.clientes["web"]
      }
      secretos = {
        REDIS_URL    = local.sec_redis
        RABBITMQ_URL = local.sec_rabbit
      }
      accesos = ["redis", "mq"]
    })
  }

  # --- Rutas publicadas en la HTTP API ---
  # jwt = true exige el token de Cognito; las lecturas públicas del catálogo y los webhooks firmados no.
  prefijos_jwt = {
    "svc-pedidos"    = ["/v1/carrito", "/v1/pedidos", "/v1/vendedor/subpedidos"]
    "svc-vendedores" = ["/v1/vendedores", "/v1/resenas", "/v1/disputas"]
    "svc-catalogo"   = ["/v1/productos", "/v1/categorias", "/v1/vendedor/productos", "/v1/cargas"]
    "svc-busqueda"   = ["/v1/busqueda", "/v1/sugerencias"]
    "svc-logistica"  = ["/v1/cotizaciones", "/v1/envios", "/v1/couriers"]
    "svc-pagos"      = ["/v1/cobros", "/v1/retenciones", "/v1/compensaciones"]
    "svc-asistente"  = ["/v1/asistente"]
  }
  rutas_por_servicio = local.prefijos_jwt

  rutas_http = merge(
    # ANY /prefijo y ANY /prefijo/{proxy+} con JWT
    merge([for s, ps in local.prefijos_jwt : merge([for p in ps : {
      "ANY ${p}"          = { servicio = s, jwt = true }
      "ANY ${p}/{proxy+}" = { servicio = s, jwt = true }
    }]...)]...),
    {
      # Lecturas públicas (navegar sin iniciar sesión): GET tiene prioridad sobre ANY
      "GET /v1/productos/{proxy+}"    = { servicio = "svc-catalogo", jwt = false }
      "GET /v1/categorias"            = { servicio = "svc-catalogo", jwt = false }
      "GET /v1/categorias/{proxy+}"   = { servicio = "svc-catalogo", jwt = false }
      "GET /v1/busqueda"              = { servicio = "svc-busqueda", jwt = false }
      "GET /v1/busqueda/{proxy+}"     = { servicio = "svc-busqueda", jwt = false }
      "GET /v1/sugerencias"           = { servicio = "svc-busqueda", jwt = false }
      "GET /v1/vendedores/{proxy+}"   = { servicio = "svc-vendedores", jwt = false }
      "GET /v1/vendedores/yo"         = { servicio = "svc-vendedores", jwt = true }
      "GET /v1/vendedores/observados" = { servicio = "svc-vendedores", jwt = true }
      # Webhooks firmados con HMAC (los valida el servicio)
      "POST /v1/webhooks/pasarela"             = { servicio = "svc-pagos", jwt = false }
      "POST /v1/webhooks/couriers/{courierId}" = { servicio = "svc-logistica", jwt = false }
    },
  )
}
