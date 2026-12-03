output "endpoint" {
  description = "URL HTTPS del dominio (OPENSEARCH_URL)"
  value       = "https://${aws_opensearch_domain.principal.endpoint}"
}

output "arn" {
  description = "ARN del dominio"
  value       = aws_opensearch_domain.principal.arn
}

output "sg_acceso_id" {
  description = "Grupo de acceso (solo svc-busqueda)"
  value       = aws_security_group.acceso.id
}
