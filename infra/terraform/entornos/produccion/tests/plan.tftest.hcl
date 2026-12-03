# Prueba sin AWS: `terraform test` hace un plan completo con proveedores simulados
# (mock_provider) usando el terraform.tfvars de este entorno. No necesita credenciales.

mock_provider "aws" {
  mock_data "aws_availability_zones" {
    defaults = { names = ["sa-east-1a", "sa-east-1b", "sa-east-1c"] }
  }
  mock_data "aws_region" {
    defaults = { region = "sa-east-1", name = "sa-east-1" }
  }
  mock_data "aws_caller_identity" {
    defaults = { account_id = "123456789012" }
  }
  mock_data "aws_partition" {
    defaults = { partition = "aws" }
  }
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}" }
  }
}

mock_provider "random" {}

run "plan_completo" {
  command = plan

  assert {
    condition     = length(output.ips_salida_nat) == 2
    error_message = "Cantidad de NAT Gateway inesperada para produccion."
  }

  assert {
    condition     = output.despliegue["svc-pedidos"] == "codedeploy" && output.despliegue["svc-tiempo-real"] == "codedeploy"
    error_message = "Tipo de despliegue inesperado para produccion."
  }

  assert {
    condition     = output.despliegue["pagos-procesos"] == "programada" && output.despliegue["logistica-importador"] == "programada"
    error_message = "pagos-procesos y logistica-importador deben ser tareas programadas."
  }

  assert {
    condition     = output.despliegue["svc-notificaciones"] == "rolling" && output.despliegue["svc-catalogo-worker"] == "rolling"
    error_message = "Los workers sin balanceador usan despliegue rolling de ECS."
  }

  assert {
    condition     = length(output.comando_inicializar_bd) == 2
    error_message = "Cantidad de instancias RDS inesperada para produccion."
  }
}
