# Módulo red: VPC con tres niveles de subred por zona (Multi-Tier, 8.6.3 y 10.4)
# - pública: NAT Gateway (y, solo en demo, svc-tiempo-real con IP pública)
# - privada de aplicación: ALB y NLB internos, tareas Fargate y endpoints de VPC
# - aislada de datos: RDS, ElastiCache, Amazon MQ y OpenSearch, sin ruta a Internet

data "aws_availability_zones" "disponibles" {
  state = "available"
}

data "aws_region" "actual" {}

locals {
  # Zonas donde corren las tareas y los almacenes
  zonas = slice(data.aws_availability_zones.disponibles.names, 0, var.cantidad_zonas)
  # Las subredes se crean en al menos 2 zonas aunque el entorno use 1 (demo): el ALB y los
  # grupos de subredes de RDS exigen 2 zonas. Las subredes no cuestan; el cómputo sigue en 1 zona.
  zonas_red = slice(data.aws_availability_zones.disponibles.names, 0, max(var.cantidad_zonas, 2))
  # /20 por subred: 0-2 públicas, 4-6 privadas, 8-10 aisladas
  publicas  = { for i, z in local.zonas_red : z => cidrsubnet(var.cidr_vpc, 4, i) }
  privadas  = { for i, z in local.zonas_red : z => cidrsubnet(var.cidr_vpc, 4, i + 4) }
  aisladas  = { for i, z in local.zonas_red : z => cidrsubnet(var.cidr_vpc, 4, i + 8) }
  region    = data.aws_region.actual.region
  nat_zonas = var.nat_por_zona ? local.zonas : []
}

resource "aws_vpc" "principal" {
  cidr_block           = var.cidr_vpc
  enable_dns_support   = true
  enable_dns_hostnames = true # necesario para los endpoints de interfaz con DNS privado
  tags                 = { Name = var.nombre }
}

# El grupo por defecto queda sin reglas: todo el tráfico usa grupos explícitos
resource "aws_default_security_group" "por_defecto" {
  vpc_id = aws_vpc.principal.id
}

resource "aws_internet_gateway" "principal" {
  vpc_id = aws_vpc.principal.id
  tags   = { Name = var.nombre }
}

resource "aws_subnet" "publica" {
  for_each          = local.publicas
  vpc_id            = aws_vpc.principal.id
  cidr_block        = each.value
  availability_zone = each.key
  # Nada recibe IP pública por defecto; la única excepción (demo) la pide explícitamente
  map_public_ip_on_launch = false
  tags                    = { Name = "${var.nombre}-publica-${each.key}", Nivel = "publica" }
}

resource "aws_subnet" "privada" {
  for_each          = local.privadas
  vpc_id            = aws_vpc.principal.id
  cidr_block        = each.value
  availability_zone = each.key
  tags              = { Name = "${var.nombre}-privada-${each.key}", Nivel = "privada" }
}

resource "aws_subnet" "aislada" {
  for_each          = local.aisladas
  vpc_id            = aws_vpc.principal.id
  cidr_block        = each.value
  availability_zone = each.key
  tags              = { Name = "${var.nombre}-aislada-${each.key}", Nivel = "aislada" }
}

# --- Rutas ---

resource "aws_route_table" "publica" {
  vpc_id = aws_vpc.principal.id
  tags   = { Name = "${var.nombre}-publica" }
}

resource "aws_route" "publica_internet" {
  route_table_id         = aws_route_table.publica.id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.principal.id
}

resource "aws_route_table_association" "publica" {
  for_each       = aws_subnet.publica
  subnet_id      = each.value.id
  route_table_id = aws_route_table.publica.id
}

resource "aws_eip" "nat" {
  for_each = toset(local.nat_zonas)
  domain   = "vpc"
  tags     = { Name = "${var.nombre}-nat-${each.key}" }
}

resource "aws_nat_gateway" "zona" {
  for_each      = toset(local.nat_zonas)
  allocation_id = aws_eip.nat[each.key].id
  subnet_id     = aws_subnet.publica[each.key].id
  tags          = { Name = "${var.nombre}-nat-${each.key}" }
  depends_on    = [aws_internet_gateway.principal]
}

# Una tabla privada por zona: cada zona sale por su propio NAT (si una zona cae, la otra sigue)
resource "aws_route_table" "privada" {
  for_each = local.privadas
  vpc_id   = aws_vpc.principal.id
  tags     = { Name = "${var.nombre}-privada-${each.key}" }
}

resource "aws_route" "privada_nat" {
  for_each               = toset(local.nat_zonas)
  route_table_id         = aws_route_table.privada[each.key].id
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.zona[each.key].id
}

resource "aws_route_table_association" "privada" {
  for_each       = aws_subnet.privada
  subnet_id      = each.value.id
  route_table_id = aws_route_table.privada[each.key].id
}

# Subredes aisladas: tabla sin ruta por defecto (solo tráfico local de la VPC)
resource "aws_route_table" "aislada" {
  vpc_id = aws_vpc.principal.id
  tags   = { Name = "${var.nombre}-aislada" }
}

resource "aws_route_table_association" "aislada" {
  for_each       = aws_subnet.aislada
  subnet_id      = each.value.id
  route_table_id = aws_route_table.aislada.id
}

# --- Endpoints de VPC ---

resource "aws_security_group" "endpoints" {
  name        = "${var.nombre}-endpoints"
  description = "Endpoints de interfaz: HTTPS desde la VPC"
  vpc_id      = aws_vpc.principal.id
  tags        = { Name = "${var.nombre}-endpoints" }
}

resource "aws_vpc_security_group_ingress_rule" "endpoints_https" {
  security_group_id = aws_security_group.endpoints.id
  description       = "HTTPS desde la VPC"
  cidr_ipv4         = var.cidr_vpc
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}

# Gateway de S3 (gratuito): lo usan ECR (capas de las imágenes) y los servicios que usan buckets
resource "aws_vpc_endpoint" "s3" {
  vpc_id            = aws_vpc.principal.id
  service_name      = "com.amazonaws.${local.region}.s3"
  vpc_endpoint_type = "Gateway"
  route_table_ids = concat(
    [for rt in aws_route_table.privada : rt.id],
    [aws_route_table.publica.id],
  )
  tags = { Name = "${var.nombre}-s3" }
}

resource "aws_vpc_endpoint" "interfaz" {
  for_each            = toset(var.endpoints_interfaz)
  vpc_id              = aws_vpc.principal.id
  service_name        = "com.amazonaws.${local.region}.${each.key}"
  vpc_endpoint_type   = "Interface"
  private_dns_enabled = true
  # Solo en las zonas con tareas (cada endpoint de interfaz cobra por zona)
  subnet_ids         = [for z in local.zonas : aws_subnet.privada[z].id]
  security_group_ids = [aws_security_group.endpoints.id]
  tags               = { Name = "${var.nombre}-${each.key}" }
}

# --- Flow Logs (opcional) ---

resource "aws_cloudwatch_log_group" "flujo" {
  count             = var.registros_flujo ? 1 : 0
  name              = "/qhatu/${var.nombre}/vpc-flow-logs"
  retention_in_days = var.dias_retencion_logs
  kms_key_id        = var.kms_key_arn
}

data "aws_iam_policy_document" "flujo_confianza" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["vpc-flow-logs.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "flujo" {
  count              = var.registros_flujo ? 1 : 0
  name               = "${var.nombre}-vpc-flow-logs"
  assume_role_policy = data.aws_iam_policy_document.flujo_confianza.json
}

data "aws_iam_policy_document" "flujo" {
  count = var.registros_flujo ? 1 : 0
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents", "logs:DescribeLogStreams"]
    resources = ["${aws_cloudwatch_log_group.flujo[0].arn}:*"]
  }
}

resource "aws_iam_role_policy" "flujo" {
  count  = var.registros_flujo ? 1 : 0
  role   = aws_iam_role.flujo[0].id
  policy = data.aws_iam_policy_document.flujo[0].json
}

resource "aws_flow_log" "vpc" {
  count           = var.registros_flujo ? 1 : 0
  vpc_id          = aws_vpc.principal.id
  traffic_type    = "REJECT"
  log_destination = aws_cloudwatch_log_group.flujo[0].arn
  iam_role_arn    = aws_iam_role.flujo[0].arn
}
