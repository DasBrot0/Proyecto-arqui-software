# Módulo api-http: Amazon API Gateway HTTP API (punto de entrada único, ADR-GLO-02, patrón Broker).
# - Autorizador JWT de Cognito en las rutas de la API.
# - Webhooks firmados (pasarela y couriers) sin JWT: los valida el servicio con HMAC.
# - Integraciones privadas por VPC Link hacia el listener de cada servicio en el ALB interno.
# - El API Gateway sobrescribe X-Usuario-Id y X-Rol con los claims del token (el cliente no puede
#   suplantarlos); en las rutas sin JWT los elimina.
# - /mcp y /v1/interno/* NO se publican: solo son alcanzables dentro de la VPC.

variable "nombre" {
  description = "Prefijo de nombres (p. ej. qhatu-produccion)"
  type        = string
}

variable "vpc_link_id" {
  description = "VPC Link (v2) hacia el ALB interno"
  type        = string
}

variable "integraciones" {
  description = "Listener del ALB por servicio: servicio => ARN del listener de producción"
  type        = map(string)
}

variable "rutas" {
  description = "Rutas publicadas: clave de ruta (p. ej. 'ANY /v1/pedidos/{proxy+}') => { servicio, jwt }"
  type = map(object({
    servicio = string
    jwt      = bool
  }))
}

variable "exigir_jwt" {
  description = "Exige el JWT de Cognito en las rutas marcadas con jwt = true. false SOLO en demo (la PWA aún no inicia sesión con Cognito)."
  type        = bool
  default     = true
}

variable "emisor_jwt" {
  description = "Emisor (iss) del user pool"
  type        = string
}

variable "audiencias_jwt" {
  description = "ID de los clientes de Cognito aceptados"
  type        = list(string)
}

variable "origenes_cors" {
  description = "Orígenes permitidos (CloudFront de la PWA y del back-office, y localhost)"
  type        = list(string)
}

variable "limite_rafaga" {
  description = "Solicitudes en ráfaga permitidas por el stage"
  type        = number
  default     = 500
}

variable "limite_tasa" {
  description = "Solicitudes por segundo sostenidas del stage"
  type        = number
  default     = 1000
}

variable "kms_key_arn" {
  description = "Llave KMS de los logs de acceso"
  type        = string
}

variable "dias_retencion_logs" {
  description = "Retención de los logs de acceso"
  type        = number
  default     = 30
}

locals {
  # Integraciones con JWT sobrescriben la identidad; las públicas la eliminan
  mapeo_con_jwt = {
    "overwrite:header.X-Usuario-Id" = "$context.authorizer.claims.sub"
    "overwrite:header.X-Rol"        = "$context.authorizer.claims.custom:rol"
  }
  mapeo_sin_jwt = {
    "remove:header.X-Usuario-Id" = "''"
    "remove:header.X-Rol"        = "''"
  }
  integraciones = merge(
    { for s, l in var.integraciones : "${s}|jwt" => { servicio = s, listener = l, jwt = true } },
    { for s, l in var.integraciones : "${s}|publica" => { servicio = s, listener = l, jwt = false } },
  )
}

resource "aws_apigatewayv2_api" "http" {
  name          = "${var.nombre}-http"
  protocol_type = "HTTP"
  description   = "APIs /v1 de Qhatu y webhooks firmados"

  cors_configuration {
    allow_origins = var.origenes_cors
    allow_methods = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
    allow_headers = ["authorization", "content-type", "idempotency-key", "x-correlation-id", "x-usuario-id"]
    max_age       = 600
  }
}

resource "aws_apigatewayv2_authorizer" "jwt" {
  api_id           = aws_apigatewayv2_api.http.id
  name             = "cognito"
  authorizer_type  = "JWT"
  identity_sources = ["$request.header.Authorization"]

  jwt_configuration {
    issuer   = var.emisor_jwt
    audience = var.audiencias_jwt
  }
}

resource "aws_apigatewayv2_integration" "servicio" {
  for_each               = local.integraciones
  api_id                 = aws_apigatewayv2_api.http.id
  description            = "${each.value.servicio} (${each.value.jwt ? "con JWT" : "sin JWT"})"
  integration_type       = "HTTP_PROXY"
  integration_method     = "ANY"
  integration_uri        = each.value.listener
  connection_type        = "VPC_LINK"
  connection_id          = var.vpc_link_id
  payload_format_version = "1.0"
  timeout_milliseconds   = 29000
  # Con JWT exigido se sobrescribe la identidad; en demo sin JWT se deja pasar X-Usuario-Id
  request_parameters = each.value.jwt ? (var.exigir_jwt ? local.mapeo_con_jwt : null) : local.mapeo_sin_jwt
}

resource "aws_apigatewayv2_route" "ruta" {
  for_each           = var.rutas
  api_id             = aws_apigatewayv2_api.http.id
  route_key          = each.key
  target             = "integrations/${aws_apigatewayv2_integration.servicio["${each.value.servicio}|${each.value.jwt ? "jwt" : "publica"}"].id}"
  authorization_type = each.value.jwt && var.exigir_jwt ? "JWT" : "NONE"
  authorizer_id      = each.value.jwt && var.exigir_jwt ? aws_apigatewayv2_authorizer.jwt.id : null
}

resource "aws_cloudwatch_log_group" "acceso" {
  name              = "/qhatu/${var.nombre}/api-http"
  retention_in_days = var.dias_retencion_logs
  kms_key_id        = var.kms_key_arn
}

resource "aws_apigatewayv2_stage" "defecto" {
  api_id      = aws_apigatewayv2_api.http.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_burst_limit = var.limite_rafaga
    throttling_rate_limit  = var.limite_tasa
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.acceso.arn
    format = jsonencode({
      requestId     = "$context.requestId"
      ip            = "$context.identity.sourceIp"
      metodo        = "$context.httpMethod"
      ruta          = "$context.routeKey"
      estado        = "$context.status"
      latenciaMs    = "$context.responseLatency"
      integracion   = "$context.integrationStatus"
      errorAuth     = "$context.authorizer.error"
      errorIntegrac = "$context.integrationErrorMessage"
    })
  }
}

output "url" {
  description = "URL base de la API (VITE_API_URL)"
  value       = aws_apigatewayv2_api.http.api_endpoint
}

output "api_id" {
  description = "ID de la HTTP API"
  value       = aws_apigatewayv2_api.http.id
}
