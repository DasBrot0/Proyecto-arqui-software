output "bucket_estado" {
  description = "Bucket a poner en backend.tf (o en -backend-config) de cada entorno"
  value       = aws_s3_bucket.estado.bucket
}

output "cuenta" {
  description = "ID de la cuenta de AWS"
  value       = data.aws_caller_identity.actual.account_id
}

output "oidc_github_arn" {
  description = "ARN del proveedor OIDC de GitHub Actions"
  value       = try(aws_iam_openid_connect_provider.github[0].arn, null)
}
