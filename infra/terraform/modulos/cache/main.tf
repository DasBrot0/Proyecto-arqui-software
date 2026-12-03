# Módulo cache: Amazon ElastiCache for Redis compartido (prefijo de claves por dueño:
# ped:, vendedor:, cat:, ws:, asi:). Nodo principal y réplica en la otra zona con
# conmutación automática; cifrado en tránsito (rediss://) y en reposo, con AUTH.
#
# Nota: 10.4 menciona persistencia AOF, pero ElastiCache no ofrece AOF en Redis 7 ni en grupos
# Multi-AZ; la durabilidad se cubre con la réplica Multi-AZ y snapshots diarios (ver reporte).

resource "aws_elasticache_subnet_group" "datos" {
  name       = var.identificador
  subnet_ids = var.subredes_aisladas
}

resource "aws_security_group" "acceso" {
  name        = "${var.identificador}-acceso"
  description = "Clientes autorizados de Redis ${var.identificador}"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.identificador}-acceso" }
}

resource "aws_security_group" "redis" {
  name        = "${var.identificador}-redis"
  description = "Redis solo desde su grupo de acceso"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.identificador}-redis" }
}

resource "aws_vpc_security_group_ingress_rule" "redis" {
  security_group_id            = aws_security_group.redis.id
  description                  = "Redis desde los clientes autorizados"
  referenced_security_group_id = aws_security_group.acceso.id
  ip_protocol                  = "tcp"
  from_port                    = 6379
  to_port                      = 6379
}

resource "random_password" "auth" {
  length  = 40
  special = false
}

resource "aws_elasticache_replication_group" "principal" {
  replication_group_id = var.identificador
  description          = "Redis compartido de Qhatu (${var.identificador})"
  engine               = "redis"
  engine_version       = var.version_motor
  node_type            = var.tipo_nodo
  port                 = 6379
  parameter_group_name = "default.redis7"

  num_cache_clusters          = 1 + var.replicas
  automatic_failover_enabled  = var.replicas > 0
  multi_az_enabled            = var.replicas > 0
  preferred_cache_cluster_azs = var.replicas == 0 && var.zona != null ? [var.zona] : null

  subnet_group_name  = aws_elasticache_subnet_group.datos.name
  security_group_ids = [aws_security_group.redis.id]

  at_rest_encryption_enabled = true
  kms_key_id                 = var.kms_key_arn
  transit_encryption_enabled = true
  auth_token                 = random_password.auth.result

  snapshot_retention_limit   = var.retencion_snapshots_dias
  snapshot_window            = "07:00-08:00"
  maintenance_window         = "sun:10:30-sun:11:30"
  auto_minor_version_upgrade = true
  apply_immediately          = true
  notification_topic_arn     = var.sns_arn
}
