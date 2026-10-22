# Estado remoto en S3 con cifrado y bloqueo por archivo (sin DynamoDB)
terraform {
  backend "s3" {
    bucket       = "qhatu-terraform-estado" # bucket creado aparte, antes del primer apply
    key          = "produccion/terraform.tfstate"
    region       = "sa-east-1"
    encrypt      = true
    use_lockfile = true
  }
}
