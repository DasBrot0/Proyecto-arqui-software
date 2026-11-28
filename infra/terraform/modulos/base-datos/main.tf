# Módulo base-datos: instancia de Amazon RDS for PostgreSQL en las subredes aisladas.
# - Multi-AZ (produccion/staging): principal en la zona a y en espera en la zona b, conmutación automática.
# - La contraseña maestra la genera y guarda RDS en Secrets Manager (manage_master_user_password).
# - Por cada base lógica se genera la clave de su usuario y un secreto con DATABASE_URL.
#   El usuario y la base se crean con la tarea "inicializador-bd" (ver docs/despliegue), porque
#   la instancia no es alcanzable desde fuera de la VPC; las tablas las crean los servicios al
#   arrancar (migraciones/ de cada servicio).

resource "aws_db_subnet_group" "datos" {
  name       = var.identificador
  subnet_ids = var.subredes_aisladas
}

# Grupo "de acceso": se asigna a las tareas que pueden conectarse a esta instancia
resource "aws_security_group" "acceso" {
  name        = "${var.identificador}-acceso"
  description = "Clientes autorizados de ${var.identificador}"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.identificador}-acceso" }
}

resource "aws_security_group" "instancia" {
  name        = "${var.identificador}-rds"
  description = "RDS ${var.identificador}: PostgreSQL solo desde su grupo de acceso"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.identificador}-rds" }
}

resource "aws_vpc_security_group_ingress_rule" "postgres" {
  security_group_id            = aws_security_group.instancia.id
  description                  = "PostgreSQL desde los clientes autorizados"
  referenced_security_group_id = aws_security_group.acceso.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

resource "aws_db_parameter_group" "postgres" {
  name   = var.identificador
  family = "postgres${var.version_motor}"

  parameter {
    name  = "rds.force_ssl"
    value = "1"
  }

  parameter {
    name  = "log_min_duration_statement"
    value = "1000" # registra consultas de más de 1 s
  }
}

resource "aws_cloudwatch_log_group" "postgres" {
  name              = "/aws/rds/instance/${var.identificador}/postgresql"
  retention_in_days = var.dias_retencion_logs
  kms_key_id        = var.kms_key_arn
}

resource "aws_db_instance" "principal" {
  identifier     = var.identificador
  engine         = "postgres"
  engine_version = var.version_motor
  instance_class = var.clase_instancia

  allocated_storage     = var.almacenamiento_gb
  max_allocated_storage = var.almacenamiento_max_gb
  storage_type          = "gp3"
  storage_encrypted     = true
  kms_key_id            = var.kms_key_arn

  db_name                       = "postgres"
  username                      = "qhatu_admin"
  manage_master_user_password   = true
  master_user_secret_kms_key_id = var.kms_key_arn

  multi_az               = var.multi_az
  availability_zone      = var.multi_az ? null : var.zona
  db_subnet_group_name   = aws_db_subnet_group.datos.name
  vpc_security_group_ids = [aws_security_group.instancia.id]
  publicly_accessible    = false
  parameter_group_name   = aws_db_parameter_group.postgres.name

  backup_retention_period    = var.retencion_backups_dias
  backup_window              = "08:00-09:00" # 03:00-04:00 en Lima
  maintenance_window         = "sun:09:30-sun:10:30"
  auto_minor_version_upgrade = true
  copy_tags_to_snapshot      = true
  deletion_protection        = var.proteccion_borrado
  skip_final_snapshot        = !var.snapshot_final
  final_snapshot_identifier  = var.snapshot_final ? "${var.identificador}-final" : null
  delete_automated_backups   = !var.snapshot_final

  enabled_cloudwatch_logs_exports = ["postgresql"]
  performance_insights_enabled    = true
  performance_insights_kms_key_id = var.kms_key_arn

  depends_on = [aws_cloudwatch_log_group.postgres]
}

# --- Usuario y secreto por base lógica ---

resource "random_password" "base" {
  for_each = toset(var.bases)
  length   = 32
  special  = false # va dentro de una URL: solo letras y números
}

resource "aws_secretsmanager_secret" "base" {
  for_each                = toset(var.bases)
  name                    = "${var.identificador}/bd/${each.key}"
  description             = "Credenciales de la base ${each.key} (usuario propio del módulo)"
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = var.proteccion_borrado ? 7 : 0
}

resource "aws_secretsmanager_secret_version" "base" {
  for_each  = toset(var.bases)
  secret_id = aws_secretsmanager_secret.base[each.key].id
  secret_string = jsonencode({
    usuario = each.key
    clave   = random_password.base[each.key].result
    base    = each.key
    host    = aws_db_instance.principal.address
    puerto  = aws_db_instance.principal.port
    # sslmode=no-verify: conexión cifrada (rds.force_ssl=1) sin validar la CA de RDS, que la
    # imagen no trae. Para validarla, agrega el bundle de CA a la imagen y usa sslrootcert.
    DATABASE_URL = "postgres://${each.key}:${random_password.base[each.key].result}@${aws_db_instance.principal.address}:${aws_db_instance.principal.port}/${each.key}?sslmode=no-verify"
  })
}

# --- Eventos (conmutación por error, reinicios) hacia SNS ---

resource "aws_db_event_subscription" "instancia" {
  count            = var.notificar_eventos ? 1 : 0
  name             = var.identificador
  sns_topic        = var.sns_arn
  source_type      = "db-instance"
  source_ids       = [aws_db_instance.principal.identifier]
  event_categories = ["failover", "failure", "maintenance", "notification", "recovery", "low storage"]
}
