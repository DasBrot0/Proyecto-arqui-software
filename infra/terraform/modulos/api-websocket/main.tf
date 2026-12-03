# Módulo api-websocket: Amazon API Gateway WebSocket API (ADR-TRE-01, 8.3).
# Rutas $connect, $disconnect y ping integradas por VPC Link (v1) con el NLB interno delante de
# svc-tiempo-real. Las WebSocket API no admiten autorizador JWT: svc-tiempo-real valida el token
# de Cognito (?token=) dentro de la integración de $connect y responde 401 para rechazarla.
#
# Mapeo hacia svc-tiempo-real (el connectionId va en la ruta y en la cabecera X-Connection-Id):
#   $connect     -> POST   /v1/conexiones                       (?token=<JWT>)
#   $disconnect  -> DELETE /v1/conexiones/{connectionId}
#   ping         -> POST   /v1/conexiones/{connectionId}/ping   (cuerpo {"accion":"ping"})

variable "nombre" {
  description = "Prefijo de nombres (p. ej. qhatu-produccion)"
  type        = string
}

variable "etapa" {
  description = "Nombre del stage (forma parte de la URL wss:// y del endpoint @connections)"
  type        = string
}

variable "vpc_link_id" {
  description = "VPC Link (v1) hacia el NLB interno"
  type        = string
}

variable "nlb_dns" {
  description = "DNS del NLB interno"
  type        = string
}

variable "puerto_nlb" {
  description = "Puerto del listener de producción del NLB"
  type        = number
  default     = 80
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

data "aws_region" "actual" {}

locals {
  base = "http://${var.nlb_dns}:${var.puerto_nlb}/v1/conexiones"
  rutas = {
    "$connect" = {
      metodo = "POST"
      uri    = local.base
      parametros = {
        "integration.request.header.X-Connection-Id" = "context.connectionId"
        "integration.request.querystring.token"      = "route.request.querystring.token"
      }
    }
    "$disconnect" = {
      metodo = "DELETE"
      uri    = "${local.base}/{connectionId}"
      parametros = {
        "integration.request.header.X-Connection-Id" = "context.connectionId"
        "integration.request.path.connectionId"      = "context.connectionId"
      }
    }
    "ping" = {
      metodo = "POST"
      uri    = "${local.base}/{connectionId}/ping"
      parametros = {
        "integration.request.header.X-Connection-Id" = "context.connectionId"
        "integration.request.path.connectionId"      = "context.connectionId"
      }
    }
  }
}

resource "aws_apigatewayv2_api" "ws" {
  name                       = "${var.nombre}-websocket"
  protocol_type              = "WEBSOCKET"
  description                = "Avisos en vivo de Qhatu (svc-tiempo-real)"
  route_selection_expression = "$request.body.accion"
}

resource "aws_apigatewayv2_integration" "ruta" {
  for_each             = local.rutas
  api_id               = aws_apigatewayv2_api.ws.id
  integration_type     = "HTTP_PROXY"
  integration_method   = each.value.metodo
  integration_uri      = each.value.uri
  connection_type      = "VPC_LINK"
  connection_id        = var.vpc_link_id
  timeout_milliseconds = 10000
  request_parameters   = each.value.parametros
}

resource "aws_apigatewayv2_route" "ruta" {
  for_each  = local.rutas
  api_id    = aws_apigatewayv2_api.ws.id
  route_key = each.key
  target    = "integrations/${aws_apigatewayv2_integration.ruta[each.key].id}"

  dynamic "request_parameter" {
    for_each = each.key == "$connect" ? [1] : []
    content {
      request_parameter_key = "route.request.querystring.token"
      required              = false
    }
  }
}

resource "aws_cloudwatch_log_group" "acceso" {
  name              = "/qhatu/${var.nombre}/api-websocket"
  retention_in_days = var.dias_retencion_logs
  kms_key_id        = var.kms_key_arn
}

resource "aws_apigatewayv2_stage" "etapa" {
  api_id      = aws_apigatewayv2_api.ws.id
  name        = var.etapa
  auto_deploy = true

  default_route_settings {
    throttling_burst_limit = 500
    throttling_rate_limit  = 1000
  }

  access_log_settings {
    destination_arn = aws_cloudwatch_log_group.acceso.arn
    format = jsonencode({
      requestId    = "$context.requestId"
      ip           = "$context.identity.sourceIp"
      ruta         = "$context.routeKey"
      evento       = "$context.eventType"
      connectionId = "$context.connectionId"
      estado       = "$context.status"
      integracion  = "$context.integrationStatus"
      error        = "$context.integrationErrorMessage"
    })
  }
}

output "url_wss" {
  description = "URL que abre la Web Qhatu (wss://...?token=<JWT>)"
  value       = "wss://${aws_apigatewayv2_api.ws.id}.execute-api.${data.aws_region.actual.region}.amazonaws.com/${var.etapa}"
}

output "endpoint_conexiones" {
  description = "Endpoint de la API de administración de conexiones (APIGW_ENDPOINT_CONEXIONES)"
  value       = "https://${aws_apigatewayv2_api.ws.id}.execute-api.${data.aws_region.actual.region}.amazonaws.com/${var.etapa}"
}

output "arn_ejecucion" {
  description = "ARN de ejecución (para execute-api:ManageConnections)"
  value       = aws_apigatewayv2_api.ws.execution_arn
}

output "api_id" {
  description = "ID de la WebSocket API"
  value       = aws_apigatewayv2_api.ws.id
}
