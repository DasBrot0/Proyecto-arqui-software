# Módulo secretos: secretos de aplicación en AWS Secrets Manager (cifrados con KMS).
# Las tareas los reciben como variables con `secrets.valueFrom` (ARN:clave::), nunca en la imagen.
#
# - generados: Terraform crea el valor (URLs con credenciales, claves maestras, secretos HMAC).
# - terceros: Terraform crea el secreto con valores "pendiente" y NO los vuelve a tocar
#   (ignore_changes); el equipo carga los reales con la CLI (ver docs/despliegue/configuracion.md).

variable "nombre" {
  description = "Prefijo de nombres (p. ej. qhatu-produccion)"
  type        = string
}

variable "kms_key_arn" {
  description = "Llave KMS de los secretos"
  type        = string
}

variable "rabbitmq_url" {
  description = "URL AMQPS con credenciales"
  type        = string
  sensitive   = true
}

variable "redis_url" {
  description = "URL rediss:// con AUTH"
  type        = string
  sensitive   = true
}

variable "couriers_webhook" {
  description = "Couriers con webhook firmado (se genera un secreto HMAC por courier)"
  type        = list(string)
  default     = ["courier-rapido", "courier-andino"]
}

variable "dias_recuperacion" {
  description = "Ventana de recuperación al borrar (0 = borrado inmediato, útil en demo)"
  type        = number
  default     = 7
}

resource "random_password" "clave_maestra" {
  for_each = toset(["vendedores", "logistica"])
  length   = 48
  special  = false
}

resource "random_password" "hmac" {
  for_each = toset(concat(["pasarela"], var.couriers_webhook))
  length   = 40
  special  = false
}

locals {
  generados = {
    compartido = {
      descripcion = "Conexiones compartidas: RabbitMQ (Amazon MQ) y Redis (ElastiCache)"
      valor = {
        RABBITMQ_URL = var.rabbitmq_url
        REDIS_URL    = var.redis_url
      }
    }
    vendedores = {
      descripcion = "Clave maestra del cifrado por campo de svc-vendedores (ADR-TAC-VEN-11)"
      valor       = { CLAVE_MAESTRA_DOCUMENTOS = random_password.clave_maestra["vendedores"].result }
    }
    logistica = {
      descripcion = "Clave maestra de datos y secretos HMAC de los webhooks de couriers (ADR-TAC-LOG-05)"
      valor = {
        CLAVE_MAESTRA_DATOS       = random_password.clave_maestra["logistica"].result
        SECRETOS_WEBHOOK_COURIERS = join(",", [for c in var.couriers_webhook : "${c}=${random_password.hmac[c].result}"])
      }
    }
    pagos-webhook = {
      descripcion = "Secreto HMAC del webhook de la pasarela (ADR-TAC-PAG-06)"
      valor       = { PASARELA_SECRETO_WEBHOOK = random_password.hmac["pasarela"].result }
    }
  }

  terceros = {
    pagos-pasarela = {
      descripcion = "Credenciales de la pasarela de pagos (solo con PASARELA_ADAPTADOR=mercadopago)"
      valor       = { MERCADOPAGO_ACCESS_TOKEN = "pendiente" }
    }
    mensajeria = {
      descripcion = "Credenciales de WhatsApp Business Cloud API y del proveedor de correo (solo las lee notificaciones-ambassador)"
      valor = {
        WHATSAPP_API_URL = "pendiente"
        WHATSAPP_TOKEN   = "pendiente"
        CORREO_API_URL   = "pendiente"
        CORREO_TOKEN     = "pendiente"
      }
    }
    logistica-couriers = {
      descripcion = "Credenciales de API y SFTP de los couriers (SECRETO_COURIERS)"
      valor       = { COURIER_SFTP_HOST = "pendiente", COURIER_SFTP_USUARIO = "pendiente", COURIER_SFTP_CLAVE = "pendiente" }
    }
  }
}

resource "aws_secretsmanager_secret" "generado" {
  for_each                = local.generados
  name                    = "${var.nombre}/app/${each.key}"
  description             = each.value.descripcion
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = var.dias_recuperacion
}

resource "aws_secretsmanager_secret_version" "generado" {
  for_each      = local.generados
  secret_id     = aws_secretsmanager_secret.generado[each.key].id
  secret_string = jsonencode(each.value.valor)
}

resource "aws_secretsmanager_secret" "tercero" {
  for_each                = local.terceros
  name                    = "${var.nombre}/terceros/${each.key}"
  description             = each.value.descripcion
  kms_key_id              = var.kms_key_arn
  recovery_window_in_days = var.dias_recuperacion
}

resource "aws_secretsmanager_secret_version" "tercero" {
  for_each      = local.terceros
  secret_id     = aws_secretsmanager_secret.tercero[each.key].id
  secret_string = jsonencode(each.value.valor)

  lifecycle {
    ignore_changes = [secret_string]
  }
}

output "arns" {
  description = "ARN de cada secreto (generados y de terceros)"
  value = merge(
    { for k, s in aws_secretsmanager_secret.generado : k => s.arn },
    { for k, s in aws_secretsmanager_secret.tercero : k => s.arn },
  )
}

output "nombres" {
  description = "Nombre de cada secreto"
  value = merge(
    { for k, s in aws_secretsmanager_secret.generado : k => s.name },
    { for k, s in aws_secretsmanager_secret.tercero : k => s.name },
  )
}
