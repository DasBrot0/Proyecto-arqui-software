# Módulo busqueda: dominio de Amazon OpenSearch Service (índice productos, con knn_vector).
# - produccion: 2 nodos de datos (uno por zona, réplica del índice) y 3 maestros dedicados.
# - demo: 1 nodo pequeño.
# El acceso se limita por red: el dominio vive en las subredes aisladas y solo acepta HTTPS
# desde el grupo de acceso, que solo tiene svc-busqueda. svc-busqueda no firma con SigV4,
# por eso la política del dominio no restringe por identidad.

data "aws_region" "actual" {}
data "aws_caller_identity" "actual" {}
data "aws_partition" "actual" {}

locals {
  zonas           = min(var.cantidad_nodos, length(var.subredes_aisladas))
  conciencia_zona = local.zonas > 1
  # Las instancias t2/t3.small no admiten cifrado en reposo
  cifrado_reposo = !can(regex("^t[23]\\.(micro|small)", var.tipo_instancia))
  arn_dominio    = "arn:${data.aws_partition.actual.partition}:es:${data.aws_region.actual.region}:${data.aws_caller_identity.actual.account_id}:domain/${var.nombre_dominio}"
}

resource "aws_security_group" "acceso" {
  name        = "${var.nombre_dominio}-acceso"
  description = "Clientes autorizados de OpenSearch ${var.nombre_dominio}"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.nombre_dominio}-acceso" }
}

resource "aws_security_group" "dominio" {
  name        = "${var.nombre_dominio}-opensearch"
  description = "OpenSearch: HTTPS solo desde su grupo de acceso"
  vpc_id      = var.vpc_id
  tags        = { Name = "${var.nombre_dominio}-opensearch" }
}

resource "aws_vpc_security_group_ingress_rule" "https" {
  security_group_id            = aws_security_group.dominio.id
  description                  = "HTTPS desde los clientes autorizados"
  referenced_security_group_id = aws_security_group.acceso.id
  ip_protocol                  = "tcp"
  from_port                    = 443
  to_port                      = 443
}

data "aws_iam_policy_document" "acceso" {
  statement {
    actions   = ["es:ESHttp*"]
    resources = ["${local.arn_dominio}/*"]
    principals {
      type        = "AWS"
      identifiers = ["*"]
    }
  }
}

resource "aws_opensearch_domain" "principal" {
  domain_name    = var.nombre_dominio
  engine_version = var.version_motor

  cluster_config {
    instance_type            = var.tipo_instancia
    instance_count           = var.cantidad_nodos
    zone_awareness_enabled   = local.conciencia_zona
    dedicated_master_enabled = var.maestros_dedicados > 0
    dedicated_master_type    = var.maestros_dedicados > 0 ? var.tipo_maestro : null
    dedicated_master_count   = var.maestros_dedicados > 0 ? var.maestros_dedicados : null

    dynamic "zone_awareness_config" {
      for_each = local.conciencia_zona ? [1] : []
      content {
        availability_zone_count = local.zonas
      }
    }
  }

  ebs_options {
    ebs_enabled = true
    volume_type = "gp3"
    volume_size = var.volumen_gb
  }

  vpc_options {
    subnet_ids         = slice(var.subredes_aisladas, 0, local.zonas)
    security_group_ids = [aws_security_group.dominio.id]
  }

  encrypt_at_rest {
    enabled    = local.cifrado_reposo
    kms_key_id = local.cifrado_reposo ? var.kms_key_arn : null
  }

  node_to_node_encryption {
    enabled = true
  }

  domain_endpoint_options {
    enforce_https       = true
    tls_security_policy = "Policy-Min-TLS-1-2-2019-07"
  }

  access_policies = data.aws_iam_policy_document.acceso.json
}
