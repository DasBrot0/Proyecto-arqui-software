# Módulo observabilidad: tema SNS de alertas y alarmas de plataforma en CloudWatch.
# Las alarmas de despliegue (5xx y p95 por servicio) las crea servicio-ecs; aquí van las
# transversales: compensación FALLIDA (8.5), almacenes y DLQ de tiempo real.

variable "nombre" {
  description = "Prefijo de nombres (p. ej. qhatu-produccion)"
  type        = string
}

variable "kms_key_arn" {
  description = "Llave KMS del tema SNS"
  type        = string
}

variable "correos" {
  description = "Correos que reciben las alertas (cada uno debe confirmar la suscripción)"
  type        = list(string)
  default     = []
}

variable "log_group_pagos" {
  description = "Grupo de logs de svc-pagos (filtro de compensaciones FALLIDA)"
  type        = string
}

variable "rds_instancias" {
  description = "Identificadores de las instancias RDS"
  type        = list(string)
}

variable "broker_mq" {
  description = "Nombre del broker de Amazon MQ"
  type        = string
}

variable "dominio_opensearch" {
  description = "Nombre del dominio de OpenSearch"
  type        = string
}

variable "cuenta" {
  description = "ID de la cuenta (dimensión ClientId de OpenSearch)"
  type        = string
}

resource "aws_sns_topic" "alertas" {
  name              = "${var.nombre}-alertas"
  kms_master_key_id = var.kms_key_arn
}

resource "aws_sns_topic_subscription" "correo" {
  for_each  = toset(var.correos)
  topic_arn = aws_sns_topic.alertas.arn
  protocol  = "email"
  endpoint  = each.key
}

# --- Compensación FALLIDA (Compensating Transaction, 8.5): avisa a Operaciones ---

resource "aws_cloudwatch_log_metric_filter" "compensacion_fallida" {
  name           = "${var.nombre}-compensacion-fallida"
  log_group_name = var.log_group_pagos
  pattern        = "{ $.mensaje = \"Compensación FALLIDA*\" }"

  metric_transformation {
    name          = "CompensacionFallida"
    namespace     = "Qhatu/${var.nombre}"
    value         = "1"
    default_value = "0"
  }
}

resource "aws_cloudwatch_metric_alarm" "compensacion_fallida" {
  alarm_name          = "${var.nombre}-compensacion-fallida"
  alarm_description   = "Una compensación quedó FALLIDA tras agotar los reintentos: requiere revisión manual"
  namespace           = "Qhatu/${var.nombre}"
  metric_name         = "CompensacionFallida"
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alertas.arn]
}

# --- Almacenes ---

resource "aws_cloudwatch_metric_alarm" "rds_cpu" {
  for_each            = toset(var.rds_instancias)
  alarm_name          = "${each.key}-cpu"
  alarm_description   = "CPU de RDS ${each.key} sobre 80% por 10 min"
  namespace           = "AWS/RDS"
  metric_name         = "CPUUtilization"
  statistic           = "Average"
  period              = 300
  evaluation_periods  = 2
  threshold           = 80
  comparison_operator = "GreaterThanThreshold"
  alarm_actions       = [aws_sns_topic.alertas.arn]
  dimensions          = { DBInstanceIdentifier = each.key }
}

resource "aws_cloudwatch_metric_alarm" "rds_almacenamiento" {
  for_each            = toset(var.rds_instancias)
  alarm_name          = "${each.key}-almacenamiento"
  alarm_description   = "Menos de 2 GB libres en RDS ${each.key}"
  namespace           = "AWS/RDS"
  metric_name         = "FreeStorageSpace"
  statistic           = "Minimum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 2147483648
  comparison_operator = "LessThanThreshold"
  alarm_actions       = [aws_sns_topic.alertas.arn]
  dimensions          = { DBInstanceIdentifier = each.key }
}

resource "aws_cloudwatch_metric_alarm" "opensearch_rojo" {
  alarm_name          = "${var.nombre}-opensearch-rojo"
  alarm_description   = "El clúster de OpenSearch está en rojo (svc-busqueda pasa a modo degradado)"
  namespace           = "AWS/ES"
  metric_name         = "ClusterStatus.red"
  statistic           = "Maximum"
  period              = 60
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  alarm_actions       = [aws_sns_topic.alertas.arn]
  dimensions = {
    DomainName = var.dominio_opensearch
    ClientId   = var.cuenta
  }
}

# Mensajes en la DLQ de tiempo real (avisos que no se pudieron procesar)
resource "aws_cloudwatch_metric_alarm" "dlq_tiempo_real" {
  alarm_name          = "${var.nombre}-dlq-tiempo-real"
  alarm_description   = "Hay mensajes en tiempo-real.eventos.dlq"
  namespace           = "AWS/AmazonMQ"
  metric_name         = "MessageCount"
  statistic           = "Maximum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 0
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alertas.arn]
  dimensions = {
    Broker      = var.broker_mq
    VirtualHost = "/"
    Queue       = "tiempo-real.eventos.dlq"
  }
}

output "sns_arn" {
  description = "Tema SNS de alertas"
  value       = aws_sns_topic.alertas.arn
}
