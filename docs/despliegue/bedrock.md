# 5. Habilitar Amazon Bedrock (opcional)

[⬅️ Configuración](configuracion.md) | [Índice](README.md) | [Siguiente: CI/CD ➡️](cicd.md)

Qhatu usa Amazon Bedrock para dos cosas:

| Servicio | Modelo | Variable | Valor por defecto en `demo` |
|---|---|---|---|
| svc-asistente | Claude (API Converse con *tool use*) | `MODELO_LENGUAJE` | `simulado` |
| svc-busqueda | Titan Text Embeddings v2 (1024 dimensiones) | `GENERADOR_EMBEDDINGS` | `simulado` |

**Es opcional.** Con `simulado` los dos servicios usan un adaptador determinista: el asistente responde y la búsqueda híbrida funciona, sin costo de modelo. Habilita Bedrock solo si quieres mostrar el modelo real, y revisa antes si [los créditos lo cubren](cuenta-y-costos.md#los-créditos-cubren-amazon-bedrock-claude).

## 1. Acceso a los modelos

En las cuentas actuales, los modelos se habilitan automáticamente la **primera vez que se invocan**, siempre que quien invoca tenga permisos de AWS Marketplace. Los roles de las tareas de Qhatu **no** tienen esos permisos (mínimo privilegio), así que la primera invocación debe hacerla una persona con tu usuario administrador:

1. Consola → **Amazon Bedrock** → región **South America (São Paulo)** → **Model catalog**.
2. Abre el modelo de Claude que vas a usar y el de **Titan Text Embeddings V2**. Si aparece *Request access* o un formulario de uso (Anthropic pide describir el caso de uso la primera vez), complétalo.
3. Prueba cada modelo en el **Playground** (*Open in playground*). Si responde, la cuenta ya tiene acceso.

## 2. ¿Está el modelo en sa-east-1? Perfiles de inferencia entre regiones

Algunos modelos de Claude **no se ofrecen directamente en sa-east-1**, solo a través de un **perfil de inferencia entre regiones** (*cross-region inference profile*): una llamada desde sa-east-1 que Bedrock atiende en otra región. Titan Text Embeddings v2 sí está disponible en sa-east-1.

```bash
# Modelos de Anthropic disponibles directamente en la región
aws bedrock list-foundation-models --region sa-east-1 --by-provider anthropic \
  --query 'modelSummaries[].[modelId,inferenceTypesSupported]' --output table

# Perfiles de inferencia que se pueden usar desde la región
aws bedrock list-inference-profiles --region sa-east-1 \
  --query 'inferenceProfileSummaries[?contains(inferenceProfileId, `anthropic`)].[inferenceProfileId,status]' --output table
```

- Si el modelo aparece en la primera lista con `ON_DEMAND`, usa su **ID de modelo** (por ejemplo `anthropic.claude-opus-5-5`).
- Si solo aparece como perfil, usa el **ID del perfil** (empieza con un prefijo de geografía, por ejemplo `global.`).

Ponlo en `terraform.tfvars`:

```hcl
funciones = {
  modelo_lenguaje              = "bedrock"
  generador_embeddings         = "bedrock"
  bedrock_modelo_id            = "<ID del modelo o del perfil>"
  bedrock_embeddings_modelo_id = "amazon.titan-embed-text-v2:0"
  # ...el resto igual
}
```

El rol de svc-asistente se ajusta solo: Terraform autoriza `bedrock:InvokeModel` sobre ese modelo y, si es un perfil, sobre el perfil y el modelo base en las regiones a las que enruta. No hay que tocar IAM a mano.

> Con un perfil entre regiones, los datos de la consulta pueden procesarse fuera de sa-east-1. Para Qhatu el asistente solo usa datos públicos del catálogo (ADR-ASI-01), así que no hay datos personales en juego.

## 3. Aplicar y desplegar

```bash
cd infra/terraform/entornos/$ENTORNO
terraform apply
```

Las tareas toman las variables nuevas en su siguiente despliegue (pipeline o `--force-new-deployment` en `demo`, ver [Configuración](configuracion.md)).

El acceso a Bedrock desde las tareas va por el **endpoint de VPC `bedrock-runtime`** (también en `demo`, que no tiene NAT).

## 4. Probar

```bash
API=$(terraform -chdir=infra/terraform/entornos/$ENTORNO output -raw url_api)
curl -s -X POST "$API/v1/asistente/consultas" \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"mensaje":"Busco una mochila para laptop de menos de 150 soles"}' | jq
```

Errores frecuentes: `AccessDeniedException` (el modelo no está habilitado en la cuenta o el ID no coincide con el autorizado), `ValidationException ... on-demand throughput isn't supported` (usa el ID del perfil de inferencia en lugar del ID del modelo). Ver [Problemas comunes](problemas-comunes.md#bedrock-accessdeniedexception-o-validationexception).

## Volver al modo simulado

`modelo_lenguaje = "simulado"` y `generador_embeddings = "simulado"` en tfvars, `terraform apply` y desplegar. Si el modelo falla en producción, también puedes apagar solo el asistente con `asistente_habilitado = false` (responde 503 y la web oculta el panel; la búsqueda normal no depende de él).

[⬅️ Configuración](configuracion.md) | [Índice](README.md) | [Siguiente: CI/CD ➡️](cicd.md)
