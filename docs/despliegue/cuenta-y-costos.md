# 2. Cuenta y costos

[⬅️ Prerrequisitos](prerrequisitos.md) | [Índice](README.md) | [Siguiente: Primer despliegue ➡️](primer-despliegue.md)

AWS cobra **por hora mientras los recursos existan**, se usen o no. Un NAT Gateway, un broker de Amazon MQ o un dominio de OpenSearch olvidados pueden consumir los créditos en pocos días. Lee esta página completa antes del primer `terraform apply`.

## 1. Crea una alerta de presupuesto antes de todo

**Opción A: consola (5 minutos)**

1. Entra a **Billing and Cost Management → Budgets → Create budget**.
2. Elige **Use a template → Monthly cost budget**.
3. Monto: por ejemplo **50 USD** (o el total de tus créditos).
4. Correos: los del equipo.
5. Crea el presupuesto. AWS avisa al 85% y al 100% del gasto real y cuando el pronóstico del mes supera el monto.
6. Agrega, si quieres, una alerta al **50%** desde *Edit → Alerts*.

**Opción B: Terraform.** `infra/terraform/bootstrap` crea el presupuesto `qhatu-mensual` con avisos al 50%, 80% y 100% del gasto real y al 100% del pronóstico. Define `presupuesto_mensual_usd` y `correo_presupuesto` en `bootstrap/terraform.tfvars` (ver [Primer despliegue](primer-despliegue.md#paso-1-bootstrap-una-vez-por-cuenta)).

> El presupuesto **avisa, no apaga nada**. La única forma de dejar de pagar es [destruir los recursos](destruir.md).

Activa también **Cost Explorer** (Billing → Cost Explorer → *Enable*): tarda unas 24 h en mostrar datos y es la mejor forma de ver qué servicio está gastando.

## 2. Costo estimado por hora y por día (sa-east-1)

> **Son estimaciones.** Se calcularon con precios aproximados de sa-east-1 y cambian con el tiempo. Antes de desplegar, verifícalas en la [AWS Pricing Calculator](https://calculator.aws/) con la región **South America (São Paulo)**. São Paulo es entre 30% y 70% más cara que us-east-1.

### `demo` (1 zona, sin NAT, 1 tarea por servicio en Fargate Spot)

| Servicio | Recursos | USD/hora (aprox.) |
|---|---|---|
| ECS Fargate (Spot) | 11 servicios: 10 de 0.25 vCPU / 0.5 GB y 1 de 0.5 vCPU / 1 GB | 0.08 |
| Amazon MQ for RabbitMQ | 1 × `mq.m7g.medium` (instancia única) | 0.17 |
| Amazon OpenSearch Service | 1 × `t3.small.search` + 10 GB | 0.06 |
| Endpoints de VPC (interfaz) | 5 endpoints × 1 zona (ECR ×2, Logs, Secrets Manager, Bedrock) | 0.08 |
| Balanceadores | ALB interno + NLB interno | 0.07 |
| Amazon RDS for PostgreSQL | 1 × `db.t4g.micro`, 20 GB gp3 | 0.04 |
| Amazon ElastiCache for Redis | 1 × `cache.t4g.micro` | 0.03 |
| IPv4 pública | svc-tiempo-real | 0.005 |
| Resto | API Gateway, Cognito, CloudFront, S3, Secrets Manager (~12 secretos), KMS, CloudWatch, Scheduler | 0.02 |
| **Total** | | **≈ 0.55 USD/h ≈ 13 USD/día** |

- Con Fargate On-Demand (sin Spot) el total sube a ~0.75 USD/h.
- Amazon MQ `mq.t3.micro` (el tipo que preveía la primera versión de 10.4) ya **no se puede crear en brokers nuevos**; el más pequeño disponible (`mq.m7g.medium`) es la partida más cara de `demo`.

### `produccion` (2 zonas, todo Multi-AZ, tareas mínimas de 10.4)

| Servicio | Recursos | USD/hora (aprox.) |
|---|---|---|
| Amazon RDS for PostgreSQL | 2 × `db.m6g.large` **Multi-AZ** (compartida y pagos), 50 GB gp3 c/u | 1.10 |
| Amazon OpenSearch Service | 2 nodos de datos + 3 maestros dedicados `m6g.large.search`, 50 GB c/u | 1.00 |
| Amazon MQ for RabbitMQ | Clúster de 3 nodos `mq.m7g.large` | 0.90 |
| ECS Fargate | 20 tareas (16 de 0.5 vCPU / 1 GB, 4 de 0.25 vCPU / 0.5 GB) | 0.75 |
| Amazon ElastiCache for Redis | 2 × `cache.m6g.large` (principal + réplica) | 0.45 |
| NAT Gateway | 2 (uno por zona), sin contar datos procesados | 0.19 |
| Endpoints de VPC (interfaz) | 5 endpoints × 2 zonas | 0.16 |
| Balanceadores | ALB + NLB internos | 0.08 |
| Resto | API Gateway, Cognito, CloudFront, S3, Secrets Manager, KMS, CloudWatch (Container Insights, alarmas), Flow Logs | 0.07 |
| **Total** | | **≈ 4.5 USD/h ≈ 110 USD/día** |

Lo que **no** está en la tabla y depende del uso: datos procesados por NAT (~0.06 USD/GB), transferencia a Internet, solicitudes de API Gateway, logs ingeridos en CloudWatch (~0.75 USD/GB) e invocaciones de Bedrock (ver abajo).

### Cómo leer estos números

| Escenario | Costo aproximado |
|---|---|
| Una tarde de pruebas en `demo` (4 h) | ~2.2 USD |
| `demo` olvidado una semana | ~90 USD |
| `produccion` 4 horas para la demo final | ~18 USD |
| `produccion` olvidado un fin de semana (60 h) | ~270 USD |

## 3. Créditos de cuenta nueva

- Las cuentas nuevas reciben **100 USD en créditos al registrarse** y **hasta 100 USD más** por completar actividades guiadas (lanzar una instancia, crear un presupuesto, etc.). Vencen a los **6 meses**.
- Revisa el saldo y la fecha de vencimiento en **Billing and Cost Management → Credits**.
- Con ~200 USD alcanzan para unas 300 horas de `demo` o unas 40 horas de `produccion`. Mezclando: muchas sesiones de `demo` y unas pocas horas de `produccion` para la presentación.

### ¿Los créditos cubren Amazon Bedrock (Claude)?

**No es seguro.** Los modelos de terceros en Bedrock, como Claude de Anthropic, se contratan y cobran a través de **AWS Marketplace**, y los créditos promocionales suelen **excluir los cargos de Marketplace**. Cómo verificarlo en tu cuenta:

1. **Billing and Cost Management → Credits**: abre el crédito y revisa la lista de servicios aplicables (*Applicable products*). Si dice "All AWS services" con exclusiones, busca "AWS Marketplace" en las exclusiones.
2. Haz una prueba pequeña (ver [Habilitar Bedrock](bedrock.md)) y al día siguiente revisa **Bills → Charges by service**: si aparece un cargo de Bedrock o de Marketplace que **no** se descontó de los créditos, no lo cubren.
3. Ante la duda, deja `MODELO_LENGUAJE=simulado` (es el valor por defecto en `demo`). El asistente funciona igual con el modelo simulado.

Titan Text Embeddings v2 (de Amazon, no de Marketplace) sí debería descontarse de los créditos, pero conviene comprobarlo igual.

Costo de referencia de Bedrock: cada consulta del asistente usa unos pocos miles de tokens; con un modelo de gama alta son centavos por consulta. Para una demo de decenas de consultas, el costo es bajo, pero **no es cero** y puede no estar cubierto por los créditos.

## 4. Plan gratuito y plan de pago

- En el **plan gratuito** AWS nunca cobra más allá de los créditos, pero algunos servicios y tamaños grandes **pueden estar bloqueados**. `demo` usa tamaños pequeños; `produccion` (`db.m6g.large`, `mq.m7g.large`, maestros dedicados de OpenSearch) podría fallar con un error de restricción de cuenta.
- Si necesitas `produccion`, **pasa al plan de pago** (Billing and Cost Management → *Upgrade plan*). Los **créditos se conservan** y se siguen descontando primero; solo pagas lo que exceda.
- En el plan de pago, la alerta de presupuesto es tu única red de seguridad: créala antes.

[⬅️ Prerrequisitos](prerrequisitos.md) | [Índice](README.md) | [Siguiente: Primer despliegue ➡️](primer-despliegue.md)
