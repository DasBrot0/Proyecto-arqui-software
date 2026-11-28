output "familia" {
  description = "Familia de la definición de tarea"
  value       = aws_ecs_task_definition.tarea.family
}

output "definicion_tarea_arn" {
  description = "ARN de la revisión creada por Terraform"
  value       = aws_ecs_task_definition.tarea.arn
}

output "servicio_nombre" {
  description = "Nombre del servicio ECS (null en tareas programadas)"
  value       = try(aws_ecs_service.servicio[0].name, null)
}

output "rol_tarea_arn" {
  description = "Rol de tarea del servicio"
  value       = aws_iam_role.tarea.arn
}

output "grupo_seguridad_id" {
  description = "Grupo de seguridad de las tareas"
  value       = aws_security_group.tarea.id
}

output "log_group" {
  description = "Grupo de logs"
  value       = aws_cloudwatch_log_group.servicio.name
}

output "grupos_destino_arn" {
  description = "Grupos de destino por color"
  value       = { for k, tg in aws_lb_target_group.color : k => tg.arn }
}

output "listener_prod_arn" {
  description = "Listener de producción (null sin balanceador)"
  value       = try(aws_lb_listener.prod[0].arn, null)
}

output "codedeploy_app" {
  description = "Aplicación de CodeDeploy (null si el despliegue es rolling)"
  value       = try(aws_codedeploy_app.servicio[0].name, null)
}

output "codedeploy_grupo" {
  description = "Grupo de despliegue de CodeDeploy"
  value       = try(aws_codedeploy_deployment_group.servicio[0].deployment_group_name, null)
}

output "despliegue" {
  description = "Tipo de despliegue: codedeploy, rolling o programada"
  value       = !var.crear_servicio ? "programada" : (local.usa_codedeploy ? "codedeploy" : "rolling")
}
