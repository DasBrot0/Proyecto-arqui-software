# Módulo mensajeria: Amazon MQ for RabbitMQ en las subredes aisladas.
# - produccion/staging: CLUSTER_MULTI_AZ (3 nodos repartidos entre zonas detrás de un endpoint).
# - demo: SINGLE_INSTANCE.
# El exchange qhatu.eventos, las colas durables y las DLQ los declara cada servicio al arrancar.
# Amazon MQ exige TLS: la URL es amqps://...:5671.

resource "aws_security_group" "acceso" {
  name        = "${var.nombre}-acceso"
  description = "Clientes autorizados del broker ${var.nombre}"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.nombre}-acceso" }
}

resource "aws_security_group" "broker" {
  name        = "${var.nombre}-mq"
  description = "AMQPS y consola solo desde su grupo de acceso"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.nombre}-mq" }
}

resource "aws_vpc_security_group_ingress_rule" "amqps" {
  security_group_id            = aws_security_group.broker.id
  description                  = "AMQPS desde los clientes autorizados"
  referenced_security_group_id = aws_security_group.acceso.id
  ip_protocol                  = "tcp"
  from_port                    = 5671
  to_port                      = 5671
}

resource "aws_vpc_security_group_ingress_rule" "consola" {
  security_group_id            = aws_security_group.broker.id
  description                  = "Consola web y API de administración"
  referenced_security_group_id = aws_security_group.acceso.id
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
}

# RabbitMQ en Amazon MQ: 12 a 250 caracteres, sin comas, dos puntos ni signos igual
resource "random_password" "broker" {
  length  = 32
  special = false
}

resource "aws_mq_broker" "principal" {
  broker_name                = var.nombre
  engine_type                = "RabbitMQ"
  engine_version             = var.version_motor
  host_instance_type         = var.tipo_instancia
  deployment_mode            = var.modo
  publicly_accessible        = false
  auto_minor_version_upgrade = true
  apply_immediately          = true
  security_groups            = [aws_security_group.broker.id]
  # SINGLE_INSTANCE acepta una sola subred; el clúster se reparte entre las zonas
  subnet_ids = var.modo == "SINGLE_INSTANCE" ? [var.subredes_aisladas[0]] : var.subredes_aisladas

  user {
    username = "qhatu"
    password = random_password.broker.result
  }

  encryption_options {
    use_aws_owned_key = false
    kms_key_id        = var.kms_key_arn
  }

  logs {
    general = true
  }

  maintenance_window_start_time {
    day_of_week = "SUNDAY"
    time_of_day = "11:30"
    time_zone   = "UTC"
  }
}
