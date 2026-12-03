output "identificador" {
  description = "Identificador de la instancia"
  value       = aws_db_instance.principal.identifier
}

output "direccion" {
  description = "Host de la instancia (no cambia tras una conmutación Multi-AZ)"
  value       = aws_db_instance.principal.address
}

output "puerto" {
  description = "Puerto de PostgreSQL"
  value       = aws_db_instance.principal.port
}

output "secreto_maestro_arn" {
  description = "Secreto con el usuario maestro (gestionado por RDS)"
  value       = aws_db_instance.principal.master_user_secret[0].secret_arn
}

output "secretos_bases" {
  description = "ARN del secreto de cada base lógica (claves: usuario, clave, DATABASE_URL)"
  value       = { for k, s in aws_secretsmanager_secret.base : k => s.arn }
}

output "sg_acceso_id" {
  description = "Grupo de acceso que deben tener las tareas clientes"
  value       = aws_security_group.acceso.id
}

output "bases" {
  description = "Bases lógicas de la instancia"
  value       = var.bases
}
