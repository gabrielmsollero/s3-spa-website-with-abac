output "region" {
  description = "AWS region where the infrastructure is deployed"
  value       = data.aws_region.current.region
}

output "bucket_name" {
  description = "Name of the bucket controlled with ABAC"
  value       = aws_s3_bucket.main.bucket
}

output "user_pool_id" {
  description = "ID of the created Cognito user pool"
  value       = aws_cognito_user_pool.main.id
}

output "app_client_id" {
  description = "ID of the Cognito user pool app client to be used for user authentication"
  value       = aws_cognito_user_pool_client.main.id
}

output "identity_pool_id" {
  description = "ID of the created Cognito identity pool"
  value       = aws_cognito_identity_pool.main.id
}
