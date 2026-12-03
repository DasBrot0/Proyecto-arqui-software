# Módulo balanceo: ALB interno (APIs REST y /mcp), NLB interno (WebSocket API) y los VPC Link.
#
# - ALB interno en las subredes privadas: destino del VPC Link de la HTTP API y de las llamadas
#   REST entre servicios. Cada servicio tiene su propio listener de producción (puerto 80NN) y su
#   listener de prueba (90NN) para el blue/green de CodeDeploy, que cambia la acción por defecto
#   de un listener (no reglas por ruta). Los listeners los crea el módulo servicio-ecs.
# - NLB interno: las WebSocket API solo se integran por VPC Link (v1) con un NLB.

variable "nombre" {
  description = "Prefijo de nombres (p. ej. qhatu-produccion)"
  type        = string
}

variable "vpc_id" {
  description = "VPC"
  type        = string
}

variable "cidr_vpc" {
  description = "CIDR de la VPC (origen permitido hacia los balanceadores internos)"
  type        = string
}

variable "subredes_privadas" {
  description = "Subredes privadas donde viven los balanceadores"
  type        = list(string)
}

variable "proteccion_borrado" {
  description = "Protección contra borrado de los balanceadores (true en produccion)"
  type        = bool
  default     = false
}

variable "rango_puertos_alb" {
  description = "Rango de puertos de los listeners del ALB (producción 80NN y prueba 90NN)"
  type        = object({ desde = number, hasta = number })
  default     = { desde = 8000, hasta = 9999 }
}

# --- Grupos de seguridad ---

resource "aws_security_group" "vpc_link" {
  name        = "${var.nombre}-vpc-link"
  description = "ENI del VPC Link de la HTTP API"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.nombre}-vpc-link" }
}

resource "aws_vpc_security_group_egress_rule" "vpc_link_alb" {
  security_group_id            = aws_security_group.vpc_link.id
  description                  = "Hacia los listeners del ALB interno"
  referenced_security_group_id = aws_security_group.alb.id
  ip_protocol                  = "tcp"
  from_port                    = var.rango_puertos_alb.desde
  to_port                      = var.rango_puertos_alb.hasta
}

resource "aws_security_group" "alb" {
  name        = "${var.nombre}-alb-interno"
  description = "ALB interno: solo desde la VPC (VPC Link y servicios)"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.nombre}-alb-interno" }
}

resource "aws_vpc_security_group_ingress_rule" "alb_vpc" {
  security_group_id = aws_security_group.alb.id
  description       = "Listeners desde la VPC"
  cidr_ipv4         = var.cidr_vpc
  ip_protocol       = "tcp"
  from_port         = var.rango_puertos_alb.desde
  to_port           = var.rango_puertos_alb.hasta
}

resource "aws_vpc_security_group_egress_rule" "alb_tareas" {
  security_group_id = aws_security_group.alb.id
  description       = "Hacia las tareas (puertos de contenedor)"
  cidr_ipv4         = var.cidr_vpc
  ip_protocol       = "tcp"
  from_port         = 3000
  to_port           = 9200
}

resource "aws_security_group" "nlb" {
  name        = "${var.nombre}-nlb-interno"
  description = "NLB interno de la WebSocket API"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.nombre}-nlb-interno" }
}

resource "aws_vpc_security_group_ingress_rule" "nlb_vpc" {
  security_group_id = aws_security_group.nlb.id
  description       = "Listeners del NLB desde la VPC"
  cidr_ipv4         = var.cidr_vpc
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 8080
}

resource "aws_vpc_security_group_egress_rule" "nlb_tareas" {
  security_group_id = aws_security_group.nlb.id
  description       = "Hacia svc-tiempo-real"
  cidr_ipv4         = var.cidr_vpc
  ip_protocol       = "tcp"
  from_port         = 3000
  to_port           = 3000
}

# --- Balanceadores ---

resource "aws_lb" "alb" {
  name                       = substr("${var.nombre}-alb", 0, 32)
  internal                   = true
  load_balancer_type         = "application"
  security_groups            = [aws_security_group.alb.id]
  subnets                    = var.subredes_privadas
  drop_invalid_header_fields = true
  enable_deletion_protection = var.proteccion_borrado
  idle_timeout               = 60
}

resource "aws_lb" "nlb" {
  name                       = substr("${var.nombre}-nlb", 0, 32)
  internal                   = true
  load_balancer_type         = "network"
  security_groups            = [aws_security_group.nlb.id]
  subnets                    = var.subredes_privadas
  enable_deletion_protection = var.proteccion_borrado
  # El tráfico del VPC Link llega por PrivateLink: no se filtra con las reglas de entrada del SG
  enforce_security_group_inbound_rules_on_private_link_traffic = "off"
  enable_cross_zone_load_balancing                             = true
}

# --- VPC Link ---

# HTTP API -> ALB interno (VPC Link v2)
resource "aws_apigatewayv2_vpc_link" "http" {
  name               = "${var.nombre}-http"
  security_group_ids = [aws_security_group.vpc_link.id]
  subnet_ids         = var.subredes_privadas
}

# WebSocket API -> NLB interno (VPC Link v1, el único tipo que admiten las WebSocket API)
resource "aws_api_gateway_vpc_link" "websocket" {
  name        = "${var.nombre}-websocket"
  target_arns = [aws_lb.nlb.arn]
}

output "alb_arn" {
  description = "ARN del ALB interno"
  value       = aws_lb.alb.arn
}

output "alb_dns" {
  description = "DNS del ALB interno"
  value       = aws_lb.alb.dns_name
}

output "alb_arn_suffix" {
  description = "Sufijo del ARN del ALB (dimensión de las métricas de CloudWatch)"
  value       = aws_lb.alb.arn_suffix
}

output "alb_sg_id" {
  description = "Grupo de seguridad del ALB"
  value       = aws_security_group.alb.id
}

output "nlb_arn" {
  description = "ARN del NLB interno"
  value       = aws_lb.nlb.arn
}

output "nlb_dns" {
  description = "DNS del NLB interno"
  value       = aws_lb.nlb.dns_name
}

output "nlb_sg_id" {
  description = "Grupo de seguridad del NLB"
  value       = aws_security_group.nlb.id
}

output "vpc_link_http_id" {
  description = "VPC Link de la HTTP API"
  value       = aws_apigatewayv2_vpc_link.http.id
}

output "vpc_link_websocket_id" {
  description = "VPC Link de la WebSocket API"
  value       = aws_api_gateway_vpc_link.websocket.id
}
