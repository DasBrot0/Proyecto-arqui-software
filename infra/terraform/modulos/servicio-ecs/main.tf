# Módulo servicio-ecs: una unidad de ejecución de Fargate genérica (10.4, asignación de tareas).
#
# Crea: definición de tarea (con sidecar opcional), rol de tarea propio, grupo de seguridad,
# logs, y según la configuración:
#   - servicio ECS con autoescalado (por CPU o por profundidad de cola);
#   - grupos de destino y listeners en el ALB o el NLB interno;
#   - CodeDeploy blue/green con reversión por alarmas (o despliegue rolling de ECS);
#   - programaciones de EventBridge Scheduler (tareas programadas, sin servicio).
#
# Línea base de seguridad (10.2, Seguridad en contenedores, capa Ejecución):
#   user no root, readonlyRootFilesystem con volumen efímero en /tmp, capabilities.drop ALL,
#   secretos con valueFrom, imagen por digest, rol de tarea separado del rol de ejecución.

data "aws_region" "actual" {}
data "aws_caller_identity" "actual" {}
data "aws_partition" "actual" {}

locals {
  nombre_completo = "${var.prefijo}-${var.nombre}"
  region          = data.aws_region.actual.region
  con_lb          = var.crear_servicio && var.balanceador != null
  es_alb          = local.con_lb && try(var.balanceador.tipo, "") == "alb"
  es_nlb          = local.con_lb && try(var.balanceador.tipo, "") == "nlb"
  usa_codedeploy  = local.con_lb && var.blue_green
  colores         = local.usa_codedeploy ? ["blue", "green"] : (local.con_lb ? ["blue"] : [])
  config_despliegue = coalesce(
    var.config_despliegue,
    local.es_nlb ? "CodeDeployDefault.ECSAllAtOnce" : "CodeDeployDefault.ECSCanary10Percent5Minutes",
  )

  # Healthcheck igual al HEALTHCHECK de las imágenes: node + fetch (la imagen no trae npm ni curl).
  # comando_salud lo reemplaza (p. ej. el latido en /tmp de svc-catalogo-worker).
  salud_http = var.ruta_salud == null || var.puerto == null ? null : [
    "CMD", "node", "-e",
    "fetch('http://127.0.0.1:${var.puerto}${var.ruta_salud}').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))",
  ]
  comando_salud = var.comando_salud != null ? var.comando_salud : local.salud_http
  healthcheck = local.comando_salud == null ? null : {
    command     = local.comando_salud
    interval    = 15
    timeout     = 5
    retries     = 3
    startPeriod = 60
  }

  base_seguridad = {
    readonlyRootFilesystem = true
    user                   = var.usuario
    privileged             = false
    linuxParameters = {
      capabilities       = { drop = ["ALL"], add = [] }
      initProcessEnabled = true
    }
    mountPoints = [{ sourceVolume = "tmp", containerPath = "/tmp", readOnly = false }]
  }

  log = {
    logDriver = "awslogs"
    options = {
      awslogs-group         = aws_cloudwatch_log_group.servicio.name
      awslogs-region        = local.region
      awslogs-stream-prefix = var.nombre
    }
  }

  contenedor_principal = merge(
    local.base_seguridad,
    {
      name             = var.nombre
      image            = var.imagen
      essential        = true
      portMappings     = var.puerto == null ? [] : [{ containerPort = var.puerto, protocol = "tcp" }]
      environment      = [for k in sort(keys(var.variables)) : { name = k, value = var.variables[k] }]
      secrets          = [for k in sort(keys(var.secretos)) : { name = k, valueFrom = var.secretos[k] }]
      stopTimeout      = 30
      logConfiguration = local.log
    },
    var.comando == null ? {} : { command = var.comando },
    local.healthcheck == null ? {} : { healthCheck = local.healthcheck },
    # El worker espera a que el sidecar (ambassador) esté HEALTHY antes de arrancar
    var.sidecar == null ? {} : { dependsOn = [{ containerName = var.sidecar.nombre, condition = "HEALTHY" }] },
  )

  contenedor_sidecar = var.sidecar == null ? null : merge(local.base_seguridad, {
    name         = var.sidecar.nombre
    image        = var.sidecar.imagen
    essential    = true
    portMappings = [{ containerPort = var.sidecar.puerto, protocol = "tcp" }]
    environment  = [for k in sort(keys(var.sidecar.variables)) : { name = k, value = var.sidecar.variables[k] }]
    secrets      = [for k in sort(keys(var.sidecar.secretos)) : { name = k, valueFrom = var.sidecar.secretos[k] }]
    healthCheck = {
      command = [
        "CMD", "node", "-e",
        "fetch('http://127.0.0.1:${var.sidecar.puerto}${var.sidecar.ruta_salud}').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))",
      ]
      interval    = 10
      timeout     = 5
      retries     = 3
      startPeriod = 30
    }
    stopTimeout      = 30
    logConfiguration = merge(local.log, { options = merge(local.log.options, { awslogs-stream-prefix = var.sidecar.nombre }) })
  })

  contenedores = compact([
    jsonencode(local.contenedor_principal),
    local.contenedor_sidecar == null ? "" : jsonencode(local.contenedor_sidecar),
  ])
}

# --- Logs ---

resource "aws_cloudwatch_log_group" "servicio" {
  name              = "/qhatu/${var.prefijo}/${var.nombre}"
  retention_in_days = var.dias_retencion_logs
  kms_key_id        = var.kms_key_arn
}

# --- Rol de tarea (mínimo privilegio, uno por servicio) ---

data "aws_iam_policy_document" "confianza" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["ecs-tasks.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.actual.account_id]
    }
  }
}

resource "aws_iam_role" "tarea" {
  name               = substr("${local.nombre_completo}-tarea", 0, 64)
  assume_role_policy = data.aws_iam_policy_document.confianza.json
}

resource "aws_iam_role_policy" "tarea" {
  count  = var.con_politica_tarea ? 1 : 0
  name   = "permisos-aplicacion"
  role   = aws_iam_role.tarea.id
  policy = var.politica_tarea_json
}

data "aws_iam_policy_document" "ecs_exec" {
  statement {
    actions = [
      "ssmmessages:CreateControlChannel",
      "ssmmessages:CreateDataChannel",
      "ssmmessages:OpenControlChannel",
      "ssmmessages:OpenDataChannel",
    ]
    resources = ["*"]
  }
}

resource "aws_iam_role_policy" "ecs_exec" {
  count  = var.ecs_exec ? 1 : 0
  name   = "ecs-exec"
  role   = aws_iam_role.tarea.id
  policy = data.aws_iam_policy_document.ecs_exec.json
}

# --- Definición de tarea ---

resource "aws_ecs_task_definition" "tarea" {
  family                   = local.nombre_completo
  requires_compatibilities = ["FARGATE"]
  network_mode             = "awsvpc"
  cpu                      = var.cpu
  memory                   = var.memoria
  execution_role_arn       = var.rol_ejecucion_arn
  task_role_arn            = aws_iam_role.tarea.arn
  container_definitions    = "[${join(",", local.contenedores)}]"

  runtime_platform {
    operating_system_family = "LINUX"
    cpu_architecture        = var.arquitectura
  }

  # Volumen efímero de la tarea montado en /tmp (la raíz es de solo lectura)
  volume {
    name = "tmp"
  }
}

# --- Red ---

resource "aws_security_group" "tarea" {
  name        = substr("${local.nombre_completo}-tarea", 0, 255)
  description = "Tareas de ${var.nombre}"
  vpc_id      = var.vpc_id
  tags        = { Name = "${local.nombre_completo}-tarea" }
}

# Solo acepta el puerto del servicio desde su balanceador (sin entrada desde Internet)
resource "aws_vpc_security_group_ingress_rule" "desde_balanceador" {
  count                        = local.con_lb ? 1 : 0
  security_group_id            = aws_security_group.tarea.id
  description                  = "Puerto del servicio desde el balanceador"
  referenced_security_group_id = var.balanceador.sg_id
  ip_protocol                  = "tcp"
  from_port                    = var.puerto
  to_port                      = var.puerto
}

resource "aws_vpc_security_group_egress_rule" "vpc" {
  security_group_id = aws_security_group.tarea.id
  description       = "Almacenes, ALB interno y endpoints de VPC"
  cidr_ipv4         = var.cidr_vpc
  ip_protocol       = "tcp"
  from_port         = 0
  to_port           = 65535
}

resource "aws_vpc_security_group_egress_rule" "internet" {
  for_each          = toset([for p in var.puertos_salida_internet : tostring(p)])
  security_group_id = aws_security_group.tarea.id
  description       = "Salida a Internet/servicios regionales en ${each.key}"
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = tonumber(each.key)
  to_port           = tonumber(each.key)
}

# --- Balanceo ---

resource "aws_lb_target_group" "color" {
  for_each             = toset(local.colores)
  name                 = substr("${replace(local.nombre_completo, "qhatu-", "q-")}-${substr(each.key, 0, 1)}", 0, 32)
  port                 = var.puerto
  protocol             = local.es_alb ? "HTTP" : "TCP"
  target_type          = "ip"
  vpc_id               = var.vpc_id
  deregistration_delay = 30

  health_check {
    enabled             = true
    protocol            = "HTTP"
    path                = coalesce(var.ruta_salud, "/salud")
    matcher             = "200-399"
    interval            = 15
    timeout             = 5
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

resource "aws_lb_listener" "prod" {
  count             = local.con_lb ? 1 : 0
  load_balancer_arn = var.balanceador.lb_arn
  port              = var.balanceador.puerto_prod
  protocol          = local.es_alb ? "HTTP" : "TCP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.color["blue"].arn
  }

  # CodeDeploy cambia el grupo de destino en cada despliegue
  lifecycle {
    ignore_changes = [default_action]
  }
}

resource "aws_lb_listener" "prueba" {
  count             = local.usa_codedeploy ? 1 : 0
  load_balancer_arn = var.balanceador.lb_arn
  port              = var.balanceador.puerto_prueba
  protocol          = local.es_alb ? "HTTP" : "TCP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.color["green"].arn
  }

  lifecycle {
    ignore_changes = [default_action]
  }
}

# --- Servicio ---

resource "aws_ecs_service" "servicio" {
  count                  = var.crear_servicio ? 1 : 0
  name                   = var.nombre
  cluster                = var.cluster_id
  task_definition        = aws_ecs_task_definition.tarea.arn
  desired_count          = var.tareas_min
  enable_execute_command = var.ecs_exec
  propagate_tags         = "SERVICE"
  # Reparte las tareas entre zonas (mínimo una por zona en los servicios críticos)
  availability_zone_rebalancing     = local.usa_codedeploy ? "DISABLED" : "ENABLED"
  health_check_grace_period_seconds = local.con_lb ? 60 : null

  capacity_provider_strategy {
    capacity_provider = var.proveedor_capacidad
    weight            = 1
  }

  network_configuration {
    subnets          = var.subredes
    security_groups  = concat([aws_security_group.tarea.id], var.grupos_seguridad_extra)
    assign_public_ip = var.ip_publica
  }

  deployment_controller {
    type = local.usa_codedeploy ? "CODE_DEPLOY" : "ECS"
  }

  dynamic "deployment_circuit_breaker" {
    for_each = local.usa_codedeploy ? [] : [1]
    content {
      enable   = true
      rollback = true
    }
  }

  deployment_minimum_healthy_percent = local.usa_codedeploy ? null : 100
  deployment_maximum_percent         = local.usa_codedeploy ? null : 200

  dynamic "load_balancer" {
    for_each = local.con_lb ? [1] : []
    content {
      target_group_arn = aws_lb_target_group.color["blue"].arn
      container_name   = var.nombre
      container_port   = var.puerto
    }
  }

  # El pipeline registra nuevas revisiones y CodeDeploy alterna los grupos de destino;
  # el autoescalado ajusta desired_count.
  lifecycle {
    ignore_changes = [task_definition, desired_count, load_balancer]
  }

  depends_on = [aws_lb_listener.prod]
}

# --- Autoescalado ---

resource "aws_appautoscaling_target" "servicio" {
  count              = var.crear_servicio ? 1 : 0
  service_namespace  = "ecs"
  scalable_dimension = "ecs:service:DesiredCount"
  resource_id        = "service/${var.cluster_nombre}/${aws_ecs_service.servicio[0].name}"
  min_capacity       = var.tareas_min
  max_capacity       = var.tareas_max
}

resource "aws_appautoscaling_policy" "cpu" {
  count              = var.crear_servicio && var.tareas_max > var.tareas_min && var.escalado_cola == null ? 1 : 0
  name               = "${local.nombre_completo}-cpu"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.servicio[0].service_namespace
  scalable_dimension = aws_appautoscaling_target.servicio[0].scalable_dimension
  resource_id        = aws_appautoscaling_target.servicio[0].resource_id

  target_tracking_scaling_policy_configuration {
    target_value       = var.escalado_cpu
    scale_in_cooldown  = 300
    scale_out_cooldown = 60
    predefined_metric_specification {
      predefined_metric_type = "ECSServiceAverageCPUUtilization"
    }
  }
}

# Workers: escalan por la profundidad de su cola en Amazon MQ (ADR-GLO-06)
resource "aws_appautoscaling_policy" "cola" {
  count              = var.crear_servicio && var.tareas_max > var.tareas_min && var.escalado_cola != null ? 1 : 0
  name               = "${local.nombre_completo}-cola"
  policy_type        = "TargetTrackingScaling"
  service_namespace  = aws_appautoscaling_target.servicio[0].service_namespace
  scalable_dimension = aws_appautoscaling_target.servicio[0].scalable_dimension
  resource_id        = aws_appautoscaling_target.servicio[0].resource_id

  target_tracking_scaling_policy_configuration {
    target_value       = var.escalado_cola.mensajes_meta
    scale_in_cooldown  = 300
    scale_out_cooldown = 60
    customized_metric_specification {
      namespace   = "AWS/AmazonMQ"
      metric_name = "MessageCount"
      statistic   = "Average"
      dimensions {
        name  = "Broker"
        value = var.escalado_cola.broker
      }
      dimensions {
        name  = "VirtualHost"
        value = "/"
      }
      dimensions {
        name  = "Queue"
        value = var.escalado_cola.cola
      }
    }
  }
}

# --- Alarmas de despliegue (ADR-TAC-CAT-02, 5.3) ---

resource "aws_cloudwatch_metric_alarm" "errores_5xx" {
  count               = local.es_alb && var.alarmas != null ? 1 : 0
  alarm_name          = "${local.nombre_completo}-5xx"
  alarm_description   = "Tasa de 5xx de ${var.nombre} mayor que 1% (con al menos 50 solicitudes/min) en 2 periodos de 1 min"
  comparison_operator = "GreaterThanThreshold"
  threshold           = 1
  evaluation_periods  = 2
  datapoints_to_alarm = 2
  treat_missing_data  = "notBreaching"
  alarm_actions       = [var.alarmas.sns_arn]
  ok_actions          = [var.alarmas.sns_arn]

  metric_query {
    id          = "tasa"
    label       = "Porcentaje de 5xx"
    return_data = true
    expression  = "IF(solicitudes >= 50, 100 * errores / solicitudes, 0)"
  }

  metric_query {
    id         = "solicitudes"
    expression = "SUM([${join(",", [for c in local.colores : "r_${c}"])}])"
  }

  metric_query {
    id         = "errores"
    expression = "SUM([${join(",", [for c in local.colores : "e_${c}"])}])"
  }

  dynamic "metric_query" {
    for_each = toset(local.colores)
    content {
      id = "r_${metric_query.key}"
      metric {
        namespace   = "AWS/ApplicationELB"
        metric_name = "RequestCount"
        period      = 60
        stat        = "Sum"
        dimensions = {
          LoadBalancer = var.balanceador.lb_arn_suffix
          TargetGroup  = aws_lb_target_group.color[metric_query.key].arn_suffix
        }
      }
    }
  }

  dynamic "metric_query" {
    for_each = toset(local.colores)
    content {
      id = "e_${metric_query.key}"
      metric {
        namespace   = "AWS/ApplicationELB"
        metric_name = "HTTPCode_Target_5XX_Count"
        period      = 60
        stat        = "Sum"
        dimensions = {
          LoadBalancer = var.balanceador.lb_arn_suffix
          TargetGroup  = aws_lb_target_group.color[metric_query.key].arn_suffix
        }
      }
    }
  }
}

resource "aws_cloudwatch_metric_alarm" "latencia_p95" {
  for_each            = local.es_alb && var.alarmas != null ? toset(local.colores) : toset([])
  alarm_name          = "${local.nombre_completo}-p95-${each.key}"
  alarm_description   = "p95 de ${var.nombre} (${each.key}) sobre ${var.alarmas.latencia_p95_maxima_s} s en 2 periodos de 1 min"
  namespace           = "AWS/ApplicationELB"
  metric_name         = "TargetResponseTime"
  extended_statistic  = "p95"
  period              = 60
  evaluation_periods  = 2
  datapoints_to_alarm = 2
  threshold           = var.alarmas.latencia_p95_maxima_s
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [var.alarmas.sns_arn]
  ok_actions          = [var.alarmas.sns_arn]
  dimensions = {
    LoadBalancer = var.balanceador.lb_arn_suffix
    TargetGroup  = aws_lb_target_group.color[each.key].arn_suffix
  }
}

# --- CodeDeploy blue/green ---

resource "aws_codedeploy_app" "servicio" {
  count            = local.usa_codedeploy ? 1 : 0
  name             = local.nombre_completo
  compute_platform = "ECS"
}

resource "aws_codedeploy_deployment_group" "servicio" {
  count                  = local.usa_codedeploy ? 1 : 0
  app_name               = aws_codedeploy_app.servicio[0].name
  deployment_group_name  = local.nombre_completo
  deployment_config_name = local.config_despliegue
  service_role_arn       = var.rol_codedeploy_arn

  auto_rollback_configuration {
    enabled = true
    events  = ["DEPLOYMENT_FAILURE", "DEPLOYMENT_STOP_ON_ALARM"]
  }

  dynamic "alarm_configuration" {
    for_each = local.es_alb && var.alarmas != null ? [1] : []
    content {
      enabled = true
      alarms = concat(
        [aws_cloudwatch_metric_alarm.errores_5xx[0].alarm_name],
        [for a in aws_cloudwatch_metric_alarm.latencia_p95 : a.alarm_name],
      )
    }
  }

  blue_green_deployment_config {
    deployment_ready_option {
      action_on_timeout = "CONTINUE_DEPLOYMENT"
    }
    terminate_blue_instances_on_deployment_success {
      action                           = "TERMINATE"
      termination_wait_time_in_minutes = var.minutos_espera_blue
    }
  }

  deployment_style {
    deployment_option = "WITH_TRAFFIC_CONTROL"
    deployment_type   = "BLUE_GREEN"
  }

  ecs_service {
    cluster_name = var.cluster_nombre
    service_name = aws_ecs_service.servicio[0].name
  }

  load_balancer_info {
    target_group_pair_info {
      prod_traffic_route {
        listener_arns = [aws_lb_listener.prod[0].arn]
      }
      test_traffic_route {
        listener_arns = [aws_lb_listener.prueba[0].arn]
      }
      target_group {
        name = aws_lb_target_group.color["blue"].name
      }
      target_group {
        name = aws_lb_target_group.color["green"].name
      }
    }
  }
}

# --- Tareas programadas (EventBridge Scheduler) ---

data "aws_iam_policy_document" "confianza_scheduler" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["scheduler.amazonaws.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "aws:SourceAccount"
      values   = [data.aws_caller_identity.actual.account_id]
    }
  }
}

resource "aws_iam_role" "scheduler" {
  count              = length(var.programaciones) > 0 ? 1 : 0
  name               = substr("${local.nombre_completo}-scheduler", 0, 64)
  assume_role_policy = data.aws_iam_policy_document.confianza_scheduler.json
}

data "aws_iam_policy_document" "scheduler" {
  statement {
    actions   = ["ecs:RunTask"]
    resources = ["${aws_ecs_task_definition.tarea.arn_without_revision}:*"]
    condition {
      test     = "ArnEquals"
      variable = "ecs:cluster"
      values   = [var.cluster_id]
    }
  }
  statement {
    actions   = ["iam:PassRole"]
    resources = [var.rol_ejecucion_arn, aws_iam_role.tarea.arn]
  }
}

resource "aws_iam_role_policy" "scheduler" {
  count  = length(var.programaciones) > 0 ? 1 : 0
  name   = "ejecutar-tarea"
  role   = aws_iam_role.scheduler[0].id
  policy = data.aws_iam_policy_document.scheduler.json
}

# Destino universal (ecs:runTask) para poder pasar el comando de cada proceso como override.
# TaskDefinition = familia: siempre usa la última revisión ACTIVE (la que registró el pipeline).
resource "aws_scheduler_schedule" "programacion" {
  for_each                     = var.programaciones
  name                         = substr("${local.nombre_completo}-${each.key}", 0, 64)
  schedule_expression          = each.value.expresion
  schedule_expression_timezone = var.zona_horaria

  flexible_time_window {
    mode = "OFF"
  }

  target {
    arn      = "arn:${data.aws_partition.actual.partition}:scheduler:::aws-sdk:ecs:runTask"
    role_arn = aws_iam_role.scheduler[0].arn
    input = jsonencode({
      Cluster        = var.cluster_id
      TaskDefinition = aws_ecs_task_definition.tarea.family
      Count          = 1
      CapacityProviderStrategy = [{
        CapacityProvider = var.proveedor_capacidad
        Weight           = 1
      }]
      NetworkConfiguration = {
        AwsvpcConfiguration = {
          Subnets        = var.subredes
          SecurityGroups = concat([aws_security_group.tarea.id], var.grupos_seguridad_extra)
          AssignPublicIp = var.ip_publica ? "ENABLED" : "DISABLED"
        }
      }
      Overrides = {
        ContainerOverrides = [{
          Name    = var.nombre
          Command = each.value.comando
        }]
      }
    })

    retry_policy {
      maximum_retry_attempts       = 2
      maximum_event_age_in_seconds = 3600
    }
  }
}
