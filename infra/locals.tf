locals {
  bucket_name                   = "bucket-with-abac-${data.aws_caller_identity.current.account_id}-${data.aws_region.current.region}-an"
  access_control_attribute_name = "tenant"
}
