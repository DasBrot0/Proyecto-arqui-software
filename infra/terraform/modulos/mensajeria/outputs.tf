output "nombre_broker" {
  description = "Nombre del broker (dimensión Broker de las métricas AWS/AmazonMQ)"
  value       = aws_mq_broker.principal.broker_name
}

output "endpoint_amqps" {
  description = "Endpoint AMQPS del broker"
  value       = aws_mq_broker.principal.instances[0].endpoints[0]
}

output "url" {
  description = "URL con credenciales (va a Secrets Manager como RABBITMQ_URL)"
  value       = replace(aws_mq_broker.principal.instances[0].endpoints[0], "amqps://", "amqps://qhatu:${random_password.broker.result}@")
  sensitive   = true
}

output "consola" {
  description = "URL de la consola web de RabbitMQ (solo desde la VPC)"
  value       = aws_mq_broker.principal.instances[0].console_url
}

output "sg_acceso_id" {
  description = "Grupo de acceso que deben tener las tareas clientes"
  value       = aws_security_group.acceso.id
}
