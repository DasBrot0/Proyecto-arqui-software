# Entorno produccion. Este archivo es IDÉNTICO en produccion, staging y demo:
# toda la diferencia está en terraform.tfvars (y en la key del estado en backend.tf).

module "qhatu" {
  source = "../../modulos/plataforma"

  entorno             = var.entorno
  cidr_vpc            = var.cidr_vpc
  red                 = var.red
  despliegue          = var.despliegue
  seguridad           = var.seguridad
  rds                 = var.rds
  redis               = var.redis
  mq                  = var.mq
  opensearch          = var.opensearch
  servicios           = var.servicios
  funciones           = var.funciones
  imagenes            = var.imagenes
  dias_retencion_logs = var.dias_retencion_logs
  correos_alertas     = var.correos_alertas
  repositorio_github  = var.repositorio_github
  oidc_github_arn     = var.oidc_github_arn
}
