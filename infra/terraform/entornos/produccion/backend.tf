# Estado remoto en S3 con cifrado y bloqueo por archivo .tflock (use_lockfile, sin DynamoDB).
# El bucket se crea con infra/terraform/bootstrap y se pasa al iniciar:
#   terraform init -backend-config=../backend.hcl
terraform {
  backend "s3" {
    key          = "produccion/terraform.tfstate"
    region       = "sa-east-1"
    encrypt      = true
    use_lockfile = true
  }
}
