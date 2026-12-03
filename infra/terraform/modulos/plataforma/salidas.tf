# Salidas y manifiesto de despliegue.
# El pipeline (.github/workflows/despliegue.yml) lee de SSM Parameter Store qué desplegar y cómo,
# así no hay nombres de recursos escritos a mano en el workflow.

resource "aws_ssm_parameter" "unidad" {
  for_each    = local.unidades
  name        = "/qhatu/${var.entorno}/despliegue/unidades/${each.key}"
  description = "Datos de despliegue de ${each.key}"
  type        = "String"
  value = jsonencode({
    familia             = module.servicio[each.key].familia
    contenedor          = each.key
    repositorio         = each.value.imagen
    servicio            = module.servicio[each.key].servicio_nombre
    despliegue          = module.servicio[each.key].despliegue
    puerto              = each.value.puerto
    codedeploy_app      = module.servicio[each.key].codedeploy_app
    codedeploy_grupo    = module.servicio[each.key].codedeploy_grupo
    sidecar_contenedor  = try(each.value.sidecar.nombre, null)
    sidecar_repositorio = each.value.sidecar == null ? null : "notificaciones-ambassador"
  })
}

resource "aws_ssm_parameter" "general" {
  name        = "/qhatu/${var.entorno}/despliegue/general"
  description = "Datos generales de despliegue de Qhatu ${var.entorno}"
  type        = "String"
  value = jsonencode({
    region                     = local.region
    cluster                    = module.cluster.cluster_nombre
    registro                   = "${local.cuenta}.dkr.ecr.${local.region}.amazonaws.com"
    prefijo_repositorios       = local.nombre
    arquitectura               = var.despliegue.arquitectura
    bucket_web                 = module.almacenamiento.buckets["web"]
    bucket_backoffice          = module.almacenamiento.buckets["backoffice"]
    distribucion_web           = module.almacenamiento.distribuciones["web"]
    distribucion_backoffice    = module.almacenamiento.distribuciones["backoffice"]
    api_url                    = module.api_http.url
    websocket_url              = module.api_websocket.url_wss
    cognito_user_pool          = module.identidad.user_pool_id
    cognito_cliente_web        = module.identidad.clientes["web"]
    cognito_cliente_backoffice = module.identidad.clientes["backoffice"]
    cognito_dominio            = module.identidad.dominio
  })
}

module "cicd" {
  source             = "../cicd"
  count              = var.oidc_github_arn != null && var.repositorio_github != null ? 1 : 0
  nombre             = local.nombre
  entorno            = var.entorno
  repositorio_github = var.repositorio_github
  oidc_github_arn    = var.oidc_github_arn
  repos_ecr_arn      = values(module.ecr.arns)
  cluster_arn        = module.cluster.cluster_id
  roles_pasables = concat(
    [module.cluster.rol_ejecucion_arn],
    [for m in module.servicio : m.rol_tarea_arn],
    [for m in module.inicializador_bd : m.rol_tarea_arn],
  )
  buckets_frontend_arn = [module.almacenamiento.buckets_arn["web"], module.almacenamiento.buckets_arn["backoffice"]]
  distribuciones_arn   = values(module.almacenamiento.distribuciones_arn)
  kms_key_arn          = aws_kms_key.principal.arn
}

output "url_web" {
  description = "PWA (Web Qhatu) en CloudFront"
  value       = module.almacenamiento.urls["web"]
}

output "url_backoffice" {
  description = "Back-office en CloudFront"
  value       = module.almacenamiento.urls["backoffice"]
}

output "url_api" {
  description = "HTTP API (VITE_API_URL)"
  value       = module.api_http.url
}

output "url_websocket" {
  description = "WebSocket API (wss://...?token=<JWT>)"
  value       = module.api_websocket.url_wss
}

output "cognito" {
  description = "Datos de Cognito para las aplicaciones cliente"
  value = {
    user_pool_id = module.identidad.user_pool_id
    clientes     = module.identidad.clientes
    dominio      = module.identidad.dominio
    emisor       = module.identidad.emisor
  }
}

output "cluster" {
  description = "Nombre del clúster ECS"
  value       = module.cluster.cluster_nombre
}

output "repositorios_ecr" {
  description = "URL de cada repositorio ECR"
  value       = module.ecr.urls
}

output "buckets" {
  description = "Buckets S3"
  value       = module.almacenamiento.buckets
}

output "distribuciones" {
  description = "ID de las distribuciones de CloudFront"
  value       = module.almacenamiento.distribuciones
}

output "rol_github_actions" {
  description = "Rol para GitHub Actions (null si no se configuró OIDC)"
  value       = try(module.cicd[0].rol_arn, null)
}

output "ips_salida_nat" {
  description = "IPs públicas de salida (registrarlas en pasarela y couriers)"
  value       = module.red.nat_ips_publicas
}

output "consola_rabbitmq" {
  description = "Consola de RabbitMQ (solo accesible desde la VPC)"
  value       = module.mensajeria.consola
}

output "secretos" {
  description = "Nombre de los secretos de aplicación y de terceros"
  value       = module.secretos.nombres
}

output "comando_inicializar_bd" {
  description = "Comandos para crear los usuarios y las bases (una vez por instancia, tras el primer apply)"
  value = { for k, m in module.inicializador_bd : k => join(" ", [
    "aws ecs run-task --region ${local.region}",
    "--cluster ${module.cluster.cluster_nombre}",
    "--task-definition ${m.familia}",
    "--capacity-provider-strategy capacityProvider=FARGATE,weight=1",
    "--network-configuration 'awsvpcConfiguration={subnets=[${join(",", module.red.subredes_privadas)}],securityGroups=[${m.grupo_seguridad_id},${local.instancias_bd[k].sg_acceso}],assignPublicIp=DISABLED}'",
  ]) }
}

output "despliegue" {
  description = "Tipo de despliegue de cada unidad (codedeploy, rolling o programada)"
  value       = { for k, m in module.servicio : k => m.despliegue }
}
