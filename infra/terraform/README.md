# Infraestructura como código (Terraform)

Esqueleto de la infraestructura de Qhatu en AWS (ADR-CAT-08), región `sa-east-1`.

- `modulos/`: módulos reutilizables (`servicio-ecs`, `base-datos`, `cache`, `mensajeria`, `busqueda`). Por ahora solo declaran variables y salidas; los recursos están comentados.
- `entornos/staging` y `entornos/produccion`: cada uno con su `main.tf` (llama a los módulos), `backend.tf` (estado en S3 con `encrypt` y `use_lockfile`), `versions.tf` y `terraform.tfvars`.

Requiere Terraform >= 1.10. El bucket del estado se crea aparte antes del primer `terraform init`.

```bash
cd infra/terraform/entornos/staging
terraform init
terraform plan -var-file=terraform.tfvars
```
