# 8. Destruir todo

[⬅️ Verificación](verificacion.md) | [Índice](README.md) | [Siguiente: Problemas comunes ➡️](problemas-comunes.md)

Hazlo **al terminar cada sesión**. Cada hora que el entorno sigue vivo cuesta (ver [Cuenta y costos](cuenta-y-costos.md)).

## 1. Destruir un entorno

```bash
export ENTORNO=demo
cd infra/terraform/entornos/$ENTORNO
terraform destroy
```

Tarda entre 15 y 30 minutos (OpenSearch, Amazon MQ y RDS son lentos de borrar).

### En `produccion`: quitar primero la protección contra borrado

`produccion` tiene protección contra borrado en RDS, los balanceadores y Cognito. Primero desactívala:

```hcl
# terraform.tfvars de produccion
seguridad = {
  exigir_jwt         = true
  proteccion_borrado = false   # antes: true
}
```

```bash
terraform apply      # solo quita la protección
terraform destroy
```

Con `proteccion_borrado = true`, Terraform también:
- toma un **snapshot final** de cada instancia RDS (`qhatu-produccion-compartida-final`, `qhatu-produccion-pagos-final`), que **sigue cobrando** almacenamiento hasta que lo borres;
- deja los secretos 7 días en "programados para borrar" (no cobran, pero impiden crear otro con el mismo nombre durante ese tiempo; ver [Problemas comunes](problemas-comunes.md#ya-existe-un-secreto-con-ese-nombre)).

En `demo` y `staging` no hay snapshot final, los buckets y repositorios se vacían solos (`force_destroy`) y los secretos se borran de inmediato.

## 2. Si `destroy` falla

| Error | Solución |
|---|---|
| `BucketNotEmpty` | Vacía el bucket: `aws s3 rm s3://<bucket> --recursive` (y, si tiene versionado, borra las versiones desde la consola: *Empty bucket*) y repite |
| `RepositoryNotEmptyException` | `aws ecr delete-repository --repository-name <repo> --force` y repite |
| `DependencyViolation` en una subred o un security group | Quedan interfaces de red de tareas o del VPC Link; espera 5-10 minutos y repite |
| `deletion protection is enabled` | Ver arriba: `proteccion_borrado = false` y `terraform apply` |
| Se cortó a mitad de camino | Ejecuta `terraform destroy` de nuevo: retoma lo que falta |

## 3. Verifica que no quedó nada

Ejecuta estos comandos en la región **sa-east-1**. Lo que cobra por hora aparece primero.

```bash
export AWS_REGION=sa-east-1

echo "--- NAT Gateways (cobran por hora)";        aws ec2 describe-nat-gateways --filter Name=state,Values=available,pending --query 'NatGateways[].[NatGatewayId,VpcId]' --output text
echo "--- IPs elásticas sin usar (cobran)";       aws ec2 describe-addresses --query 'Addresses[].[PublicIp,AllocationId,AssociationId]' --output text
echo "--- Dominios de OpenSearch";               aws opensearch list-domain-names --query 'DomainNames[].DomainName' --output text
echo "--- Brokers de Amazon MQ";                 aws mq list-brokers --query 'BrokerSummaries[].[BrokerName,BrokerState]' --output text
echo "--- Instancias RDS";                       aws rds describe-db-instances --query 'DBInstances[].[DBInstanceIdentifier,DBInstanceStatus]' --output text
echo "--- Snapshots manuales de RDS (cobran)";   aws rds describe-db-snapshots --snapshot-type manual --query 'DBSnapshots[].[DBSnapshotIdentifier,AllocatedStorage]' --output text
echo "--- ElastiCache";                          aws elasticache describe-replication-groups --query 'ReplicationGroups[].ReplicationGroupId' --output text
echo "--- Balanceadores";                        aws elbv2 describe-load-balancers --query 'LoadBalancers[].LoadBalancerName' --output text
echo "--- Endpoints de VPC";                     aws ec2 describe-vpc-endpoints --query 'VpcEndpoints[].[VpcEndpointId,ServiceName]' --output text
echo "--- Clústeres ECS";                        aws ecs list-clusters --query 'clusterArns' --output text
echo "--- VPCs de Qhatu";                        aws ec2 describe-vpcs --filters Name=tag:Proyecto,Values=qhatu --query 'Vpcs[].VpcId' --output text
echo "--- Buckets de Qhatu";                     aws s3 ls | grep qhatu
echo "--- Repositorios ECR";                     aws ecr describe-repositories --query 'repositories[].repositoryName' --output text
echo "--- Grupos de logs de Qhatu";              aws logs describe-log-groups --log-group-name-prefix /qhatu --query 'logGroups[].logGroupName' --output text
echo "--- Grupos de logs de RDS";                aws logs describe-log-groups --log-group-name-prefix /aws/rds/instance/qhatu --query 'logGroups[].logGroupName' --output text
echo "--- Secretos";                             aws secretsmanager list-secrets --query 'SecretList[?starts_with(Name, `qhatu`)].Name' --output text
echo "--- APIs de API Gateway";                  aws apigatewayv2 get-apis --query 'Items[].[Name,ProtocolType]' --output text
echo "--- Distribuciones de CloudFront";         aws cloudfront list-distributions --query 'DistributionList.Items[].[Id,Comment]' --output text
```

Lo esperado tras destruir **todos** los entornos: todo vacío, salvo lo que crea `bootstrap/`:
- el bucket del estado (`qhatu-terraform-estado-...`, casi sin costo);
- el proveedor OIDC, el rol de logs de API Gateway, el rol vinculado de OpenSearch y el presupuesto (sin costo).

Si quedó algo:

```bash
aws rds delete-db-snapshot --db-snapshot-identifier qhatu-produccion-compartida-final
aws rds delete-db-snapshot --db-snapshot-identifier qhatu-produccion-pagos-final
aws ec2 release-address --allocation-id <eipalloc-...>
aws logs delete-log-group --log-group-name <grupo>
aws s3 rb s3://<bucket> --force
```

Las llaves KMS quedan **pendientes de borrado** 7 días (30 en produccion) y cuestan 1 USD/mes mientras tanto; es normal.

Al día siguiente, revisa **Billing → Bills** o **Cost Explorer** (agrupado por servicio) para confirmar que el gasto diario bajó a casi cero.

## 4. Borrar también el bootstrap (al terminar el curso)

```bash
cd infra/terraform/bootstrap
# El bucket tiene prevent_destroy: quita ese bloque lifecycle de main.tf, vacía el bucket y luego:
aws s3 rm s3://qhatu-terraform-estado-<cuenta> --recursive
terraform destroy
```

Antes de borrar el bucket, borra también las versiones antiguas (consola → bucket → *Empty*).

[⬅️ Verificación](verificacion.md) | [Índice](README.md) | [Siguiente: Problemas comunes ➡️](problemas-comunes.md)
