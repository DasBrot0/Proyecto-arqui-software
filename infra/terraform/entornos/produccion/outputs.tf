output "url_web" {
  description = "PWA (Web Qhatu)"
  value       = module.qhatu.url_web
}

output "url_backoffice" {
  description = "Back-office"
  value       = module.qhatu.url_backoffice
}

output "url_api" {
  description = "HTTP API (VITE_API_URL)"
  value       = module.qhatu.url_api
}

output "url_websocket" {
  description = "WebSocket API"
  value       = module.qhatu.url_websocket
}

output "cognito" {
  description = "User pool, clientes y dominio de Cognito"
  value       = module.qhatu.cognito
}

output "cluster" {
  description = "Clúster ECS"
  value       = module.qhatu.cluster
}

output "repositorios_ecr" {
  description = "Repositorios ECR"
  value       = module.qhatu.repositorios_ecr
}

output "buckets" {
  description = "Buckets S3"
  value       = module.qhatu.buckets
}

output "distribuciones" {
  description = "Distribuciones de CloudFront"
  value       = module.qhatu.distribuciones
}

output "rol_github_actions" {
  description = "Rol para GitHub Actions"
  value       = module.qhatu.rol_github_actions
}

output "ips_salida_nat" {
  description = "IPs públicas de salida"
  value       = module.qhatu.ips_salida_nat
}

output "consola_rabbitmq" {
  description = "Consola de RabbitMQ (desde la VPC)"
  value       = module.qhatu.consola_rabbitmq
}

output "secretos" {
  description = "Secretos de aplicación y de terceros"
  value       = module.qhatu.secretos
}

output "comando_inicializar_bd" {
  description = "Comandos para crear usuarios y bases"
  value       = module.qhatu.comando_inicializar_bd
}

output "despliegue" {
  description = "Tipo de despliegue por unidad"
  value       = module.qhatu.despliegue
}
