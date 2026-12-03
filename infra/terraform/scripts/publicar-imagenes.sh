#!/usr/bin/env bash
# Publica las imágenes en ECR desde tu máquina (primer despliegue, antes de configurar CI/CD).
#
# Uso (desde la raíz del repositorio, con credenciales de AWS y Docker activos):
#   infra/terraform/scripts/publicar-imagenes.sh demo
#   infra/terraform/scripts/publicar-imagenes.sh demo svc-pedidos svc-pagos   # solo algunas
#
# Hace lo mismo que el workflow de despliegue: build (docker build -f servicios/<imagen>/Dockerfile
# con contexto en la raíz del monorepo), push con etiqueta = hash
# del commit (etiquetas inmutables) y anota el DIGEST de cada imagen en
#   infra/terraform/entornos/<entorno>/imagenes.auto.tfvars.json
# para que el siguiente `terraform apply` cree las definiciones de tarea con la imagen por digest.
set -euo pipefail

ENTORNO="${1:?Uso: publicar-imagenes.sh <demo|staging|produccion> [imagen ...]}"
shift || true
RAIZ="$(git rev-parse --show-toplevel)"
DIR_ENTORNO="$RAIZ/infra/terraform/entornos/$ENTORNO"
PLATAFORMA="${PLATAFORMA:-linux/amd64}"
TODAS=(svc-pedidos svc-notificaciones notificaciones-ambassador svc-vendedores svc-catalogo
  svc-busqueda svc-logistica svc-pagos svc-asistente catalogo-mcp svc-tiempo-real)
IMAGENES=("$@")
[ "${#IMAGENES[@]}" -gt 0 ] || IMAGENES=("${TODAS[@]}")

command -v jq >/dev/null || { echo "Falta jq"; exit 1; }
REGION="${AWS_REGION:-$(aws configure get region 2>/dev/null || echo sa-east-1)}"
CUENTA="$(aws sts get-caller-identity --query Account --output text)"
# Repositorios creados por el módulo ecr: <registro>/qhatu-<entorno>/<imagen>
REGISTRO="$CUENTA.dkr.ecr.$REGION.amazonaws.com"
ETIQUETA="$(git -C "$RAIZ" rev-parse HEAD)"
if [ -n "$(git -C "$RAIZ" status --porcelain servicios contratos package-lock.json)" ]; then
  # Con cambios sin commit, la etiqueta no puede ser el hash (las etiquetas son inmutables)
  ETIQUETA="$ETIQUETA-local-$(date +%Y%m%d%H%M%S)"
fi

aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "$REGISTRO"

SALIDA="$DIR_ENTORNO/imagenes.auto.tfvars.json"
[ -f "$SALIDA" ] || echo '{"imagenes":{}}' > "$SALIDA"

for img in "${IMAGENES[@]}"; do
  repo="qhatu-$ENTORNO/$img"
  repo_url="$REGISTRO/$repo"
  aws ecr describe-repositories --region "$REGION" --repository-names "$repo" >/dev/null ||
    { echo "No existe el repositorio $repo: aplica primero el módulo ecr (ver primer-despliegue.md)"; exit 1; }
  echo "==> $img"
  # Contexto = raíz del monorepo (lockfile común); el Dockerfile ya incluye contratos/eventos
  docker build --platform "$PLATAFORMA" -f "$RAIZ/servicios/$img/Dockerfile" -t "$repo_url:$ETIQUETA" "$RAIZ"
  docker push "$repo_url:$ETIQUETA"
  digest="$(aws ecr describe-images --region "$REGION" --repository-name "$repo" \
    --image-ids imageTag="$ETIQUETA" --query 'imageDetails[0].imageDigest' --output text)"
  jq --arg k "$img" --arg v "$digest" '.imagenes[$k] = $v' "$SALIDA" > "$SALIDA.tmp" && mv "$SALIDA.tmp" "$SALIDA"
  echo "    $digest"
done

echo
echo "Digests guardados en $SALIDA"
echo "Siguiente paso: terraform -chdir=$DIR_ENTORNO apply"
