# Rol de tarea con mínimo privilegio por servicio (10.2, Seguridad en contenedores).
# Los servicios que no aparecen aquí tienen un rol sin permisos: solo usan red (ALB, Redis, MQ)
# y sus secretos los inyecta el rol de ejecución.

locals {
  # Un perfil de inferencia (global./us./eu./...) enruta a modelos de varias regiones:
  # se autoriza el perfil y el modelo base en cualquier región.
  prefijo_perfil  = "/^(global|us|eu|apac|jp|au|ca|sa|us-gov)\\./"
  modelo_base_llm = replace(var.funciones.bedrock_modelo_id, local.prefijo_perfil, "")
  modelo_base_emb = replace(var.funciones.bedrock_embeddings_modelo_id, local.prefijo_perfil, "")

  arns_modelo = {
    llm = distinct([
      "arn:${local.particion}:bedrock:*::foundation-model/${local.modelo_base_llm}",
      "arn:${local.particion}:bedrock:::foundation-model/${local.modelo_base_llm}",
      "arn:${local.particion}:bedrock:${local.region}:${local.cuenta}:inference-profile/${var.funciones.bedrock_modelo_id}",
    ])
    emb = distinct([
      "arn:${local.particion}:bedrock:*::foundation-model/${local.modelo_base_emb}",
      "arn:${local.particion}:bedrock:${local.region}:${local.cuenta}:inference-profile/${var.funciones.bedrock_embeddings_modelo_id}",
    ])
  }

  politicas = {
    "svc-vendedores"       = data.aws_iam_policy_document.vendedores.json
    "svc-catalogo"         = data.aws_iam_policy_document.catalogo.json
    "svc-catalogo-worker"  = data.aws_iam_policy_document.catalogo.json
    "svc-busqueda"         = data.aws_iam_policy_document.busqueda.json
    "svc-logistica"        = data.aws_iam_policy_document.logistica.json
    "logistica-importador" = data.aws_iam_policy_document.logistica.json
    "svc-pagos"            = data.aws_iam_policy_document.pagos.json
    "pagos-procesos"       = data.aws_iam_policy_document.pagos.json
    "svc-asistente"        = data.aws_iam_policy_document.asistente.json
    "svc-tiempo-real"      = data.aws_iam_policy_document.tiempo_real.json
  }

  b = module.almacenamiento.buckets_arn
}

data "aws_iam_policy_document" "vendedores" {
  statement {
    sid       = "EvidenciasS3"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["${local.b["evidencias"]}/*"]
  }
  statement {
    sid       = "CifradoS3"
    actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
    resources = [aws_kms_key.principal.arn]
  }
}

data "aws_iam_policy_document" "catalogo" {
  statement {
    sid       = "CargasEImagenes"
    actions   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
    resources = ["${local.b["cargas"]}/*", "${local.b["imagenes"]}/*"]
  }
  statement {
    sid       = "ListarCargas"
    actions   = ["s3:ListBucket"]
    resources = [local.b["cargas"]]
  }
  statement {
    sid       = "CifradoS3"
    actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
    resources = [aws_kms_key.principal.arn]
  }
}

data "aws_iam_policy_document" "busqueda" {
  statement {
    sid       = "EmbeddingsTitan"
    actions   = ["bedrock:InvokeModel"]
    resources = local.arns_modelo.emb
  }
  statement {
    sid       = "IndiceOpenSearch"
    actions   = ["es:ESHttpGet", "es:ESHttpHead", "es:ESHttpPost", "es:ESHttpPut", "es:ESHttpDelete"]
    resources = ["${module.busqueda.arn}/*"]
  }
}

data "aws_iam_policy_document" "logistica" {
  statement {
    sid       = "ArchivosCouriers"
    actions   = ["s3:GetObject", "s3:PutObject"]
    resources = ["${local.b["couriers"]}/*"]
  }
  statement {
    sid       = "ListarArchivosCouriers"
    actions   = ["s3:ListBucket"]
    resources = [local.b["couriers"]]
  }
  # Credenciales de couriers leídas al iniciar con caché de 5 min (ADR-TAC-LOG-05)
  statement {
    sid       = "SecretosCouriers"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [module.secretos.arns["logistica-couriers"]]
  }
  statement {
    sid       = "Cifrado"
    actions   = ["kms:GenerateDataKey", "kms:Decrypt"]
    resources = [aws_kms_key.principal.arn]
  }
}

data "aws_iam_policy_document" "pagos" {
  statement {
    sid       = "SecretoPasarela"
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [module.secretos.arns["pagos-pasarela"]]
  }
  statement {
    sid       = "Cifrado"
    actions   = ["kms:Decrypt"]
    resources = [aws_kms_key.principal.arn]
  }
}

# svc-asistente solo puede invocar su modelo (API Converse usa bedrock:InvokeModel)
data "aws_iam_policy_document" "asistente" {
  statement {
    sid       = "ModeloDelAsistente"
    actions   = ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"]
    resources = local.arns_modelo.llm
  }
}

# svc-tiempo-real solo administra conexiones de su WebSocket API
data "aws_iam_policy_document" "tiempo_real" {
  statement {
    sid     = "AdministrarConexiones"
    actions = ["execute-api:ManageConnections"]
    resources = [
      "${module.api_websocket.arn_ejecucion}/${var.entorno}/POST/@connections/*",
      "${module.api_websocket.arn_ejecucion}/${var.entorno}/GET/@connections/*",
      "${module.api_websocket.arn_ejecucion}/${var.entorno}/DELETE/@connections/*",
    ]
  }
}
