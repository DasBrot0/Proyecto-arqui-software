# Configuración de TFLint (10.4: fmt, validate y tflint en cada PR de infraestructura).
# Uso, desde un entorno:  tflint --init && tflint --chdir=entornos/demo --config=$(pwd)/.tflint.hcl --call-module-type=all

config {
  call_module_type = "all"
}

plugin "terraform" {
  enabled = true
  preset  = "recommended"
}

# Reglas de AWS: tipos de instancia válidos, versiones de motor, etc.
plugin "aws" {
  enabled = true
  version = "0.50.0"
  source  = "github.com/terraform-linters/tflint-ruleset-aws"
}

rule "terraform_naming_convention" {
  enabled = true
  format  = "snake_case"
}

rule "terraform_documented_variables" {
  enabled = true
}

rule "terraform_documented_outputs" {
  enabled = true
}
