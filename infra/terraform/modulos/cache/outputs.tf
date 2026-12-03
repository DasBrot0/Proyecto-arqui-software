output "endpoint" {
  description = "Endpoint principal (no cambia tras la conmutación)"
  value       = aws_elasticache_replication_group.principal.primary_endpoint_address
}

output "puerto" {
  description = "Puerto de Redis"
  value       = aws_elasticache_replication_group.principal.port
}

output "url" {
  description = "URL de conexión con TLS y AUTH (va a Secrets Manager como REDIS_URL)"
  value       = "rediss://:${random_password.auth.result}@${aws_elasticache_replication_group.principal.primary_endpoint_address}:${aws_elasticache_replication_group.principal.port}"
  sensitive   = true
}

output "sg_acceso_id" {
  description = "Grupo de acceso que deben tener las tareas clientes"
  value       = aws_security_group.acceso.id
}
