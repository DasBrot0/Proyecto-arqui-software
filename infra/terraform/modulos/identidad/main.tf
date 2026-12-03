# Módulo identidad: Amazon Cognito (ADR-GLO-02).
# User pool único con grupos por rol, MFA opcional (TOTP) y dos clientes públicos con PKCE:
# Web Qhatu (PWA) y Back-office. El atributo custom:rol lo usa el API Gateway para enviar X-Rol.

variable "nombre" {
  description = "Prefijo de nombres (p. ej. qhatu-produccion)"
  type        = string
}

variable "urls_retorno" {
  description = "URLs de retorno OAuth por cliente (CloudFront y localhost)"
  type = object({
    web        = list(string)
    backoffice = list(string)
  })
}

variable "grupos" {
  description = "Grupos (roles) del user pool"
  type        = map(string)
  default = {
    comprador      = "Compradores"
    vendedor       = "Vendedores"
    admin-catalogo = "Moderación y categorías del catálogo"
    analista       = "Verificación de vendedores y disputas"
    coordinador    = "Coordinación logística y couriers"
    finanzas       = "Liquidaciones, conciliación y compensaciones"
    operaciones    = "Operación de la plataforma"
  }
}

variable "permitir_usuario_clave" {
  description = "Habilita USER_PASSWORD_AUTH (útil para pruebas con curl; false en produccion)"
  type        = bool
  default     = false
}

variable "proteccion_borrado" {
  description = "Protección contra borrado del user pool"
  type        = bool
  default     = false
}

resource "aws_cognito_user_pool" "principal" {
  name                     = var.nombre
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]
  mfa_configuration        = "OPTIONAL"
  deletion_protection      = var.proteccion_borrado ? "ACTIVE" : "INACTIVE"

  software_token_mfa_configuration {
    enabled = true
  }

  password_policy {
    minimum_length                   = 10
    require_lowercase                = true
    require_uppercase                = true
    require_numbers                  = true
    require_symbols                  = false
    temporary_password_validity_days = 7
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  # Rol principal del usuario; solo lo escribe un administrador (no está en write_attributes)
  schema {
    name                     = "rol"
    attribute_data_type      = "String"
    mutable                  = true
    developer_only_attribute = false
    string_attribute_constraints {
      min_length = 0
      max_length = 40
    }
  }

  admin_create_user_config {
    allow_admin_create_user_only = false
  }
}

resource "aws_cognito_user_group" "rol" {
  for_each     = var.grupos
  user_pool_id = aws_cognito_user_pool.principal.id
  name         = each.key
  description  = each.value
}

resource "random_id" "dominio" {
  byte_length = 3
}

resource "aws_cognito_user_pool_domain" "principal" {
  domain       = "${var.nombre}-${random_id.dominio.hex}"
  user_pool_id = aws_cognito_user_pool.principal.id
}

locals {
  flujos = concat(
    ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"],
    var.permitir_usuario_clave ? ["ALLOW_USER_PASSWORD_AUTH"] : [],
  )
  clientes = {
    web        = var.urls_retorno.web
    backoffice = var.urls_retorno.backoffice
  }
}

resource "aws_cognito_user_pool_client" "cliente" {
  for_each        = local.clientes
  name            = "${var.nombre}-${each.key}"
  user_pool_id    = aws_cognito_user_pool.principal.id
  generate_secret = false # clientes públicos (SPA) con PKCE

  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "email", "profile"]
  supported_identity_providers         = ["COGNITO"]
  callback_urls                        = each.value
  logout_urls                          = each.value

  explicit_auth_flows           = local.flujos
  prevent_user_existence_errors = "ENABLED"
  enable_token_revocation       = true

  access_token_validity  = 60
  id_token_validity      = 60
  refresh_token_validity = 30
  token_validity_units {
    access_token  = "minutes"
    id_token      = "minutes"
    refresh_token = "days"
  }

  read_attributes  = ["email", "email_verified", "name", "custom:rol"]
  write_attributes = ["email", "name"]
}

data "aws_region" "actual" {}

output "user_pool_id" {
  description = "ID del user pool"
  value       = aws_cognito_user_pool.principal.id
}

output "user_pool_arn" {
  description = "ARN del user pool"
  value       = aws_cognito_user_pool.principal.arn
}

output "emisor" {
  description = "Emisor (iss) de los JWT"
  value       = "https://cognito-idp.${data.aws_region.actual.region}.amazonaws.com/${aws_cognito_user_pool.principal.id}"
}

output "clientes" {
  description = "ID de cliente por aplicación"
  value       = { for k, c in aws_cognito_user_pool_client.cliente : k => c.id }
}

output "dominio" {
  description = "Dominio del inicio de sesión alojado (Hosted UI)"
  value       = "https://${aws_cognito_user_pool_domain.principal.domain}.auth.${data.aws_region.actual.region}.amazoncognito.com"
}
