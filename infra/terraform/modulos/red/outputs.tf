output "vpc_id" {
  description = "ID de la VPC"
  value       = aws_vpc.principal.id
}

output "cidr_vpc" {
  description = "CIDR de la VPC"
  value       = aws_vpc.principal.cidr_block
}

output "zonas" {
  description = "Zonas de disponibilidad usadas"
  value       = local.zonas
}

output "subredes_publicas" {
  description = "Subredes públicas de las zonas con tareas"
  value       = [for z in local.zonas : aws_subnet.publica[z].id]
}

output "subredes_privadas" {
  description = "Subredes privadas de las zonas con tareas"
  value       = [for z in local.zonas : aws_subnet.privada[z].id]
}

output "subredes_privadas_balanceo" {
  description = "Subredes privadas de al menos 2 zonas (el ALB exige 2 zonas)"
  value       = [for z in local.zonas_red : aws_subnet.privada[z].id]
}

output "subredes_aisladas" {
  description = "Subredes aisladas de al menos 2 zonas (grupos de subredes de RDS y ElastiCache)"
  value       = [for z in local.zonas_red : aws_subnet.aislada[z].id]
}

output "nat_ips_publicas" {
  description = "IPs públicas de salida (para registrarlas en terceros: pasarela, couriers)"
  value       = [for e in aws_eip.nat : e.public_ip]
}
