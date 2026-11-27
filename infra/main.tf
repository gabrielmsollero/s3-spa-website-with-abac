data "aws_caller_identity" "current" {}
data "aws_region" "current" {}

resource "aws_s3_bucket" "main" {
  bucket           = local.bucket_name
  bucket_namespace = "account-regional"
}

resource "aws_cognito_user_pool" "main" {
  name = "abac-bucket-user-pool"

  schema {
    name                = local.access_control_attribute_name
    attribute_data_type = "String"
    mutable             = false

    string_attribute_constraints {
      min_length = 0
      max_length = 128
    }
  }
}

resource "aws_cognito_user_pool_client" "main" {
  name = "abac-bucket-user-pool-client"

  user_pool_id = aws_cognito_user_pool.main.id

  explicit_auth_flows = ["USER_PASSWORD_AUTH"]

  # users cannot be able to update their own tenant, and it is writable by default.
  # if you specify an empty set, all attributes will be writable so I'm defining one.
  write_attributes = ["preferred_username"]
}

# use for visual customization:
# resource "aws_cognito_managed_login_branding" "main" {}

resource "aws_cognito_identity_pool" "main" {
  identity_pool_name = "abac-bucket-users-id-pool"

  allow_unauthenticated_identities = false

  cognito_identity_providers {
    client_id     = aws_cognito_user_pool_client.main.id
    provider_name = aws_cognito_user_pool.main.endpoint
  }
}

resource "aws_cognito_identity_pool_provider_principal_tag" "abac_attribute_tag" {
  identity_pool_id       = aws_cognito_identity_pool.main.id
  identity_provider_name = aws_cognito_user_pool.main.endpoint

  use_defaults = false # otherwise it won't map custom attributes

  principal_tags = {
    "${local.access_control_attribute_name}" = "custom:${local.access_control_attribute_name}"
  }
}

data "aws_iam_policy_document" "cognito_assume_role" {
  statement {
    principals {
      type        = "Federated"
      identifiers = ["cognito-identity.amazonaws.com"]
    }

    actions = ["sts:AssumeRoleWithWebIdentity", "sts:TagSession"]

    # only users from the specified identity pool
    condition {
      test     = "StringEquals"
      variable = "cognito-identity.amazonaws.com:aud"
      values   = [aws_cognito_identity_pool.main.id]
    }

    # in my case this role is intended to be used by authenticated users only
    condition {
      test     = "ForAnyValue:StringLike"
      variable = "cognito-identity.amazonaws.com:amr"
      values   = ["authenticated"]
    }
  }
}

resource "aws_iam_role" "authenticated" {
  name = "id-pool-authenticated-role"

  assume_role_policy = data.aws_iam_policy_document.cognito_assume_role.json
}

resource "aws_iam_policy" "attribute_based_bucket_access_policy" {
  name = "attribute-based-bucket-access-policy-${local.bucket_name}"

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect   = "Allow"
        Action   = "cognito-identity:GetCredentialsForIdentity",
        Resource = "*"
      },
      {
        Effect   = "Allow",
        Action   = "s3:ListBucket",
        Resource = aws_s3_bucket.main.arn,
        Condition = {
          StringLike = {
            "s3:prefix" = "$${aws:PrincipalTag/${local.access_control_attribute_name}}/*"
          }
        }
      },
      {
        Effect   = "Allow",
        Action   = "s3:GetObject",
        Resource = "${aws_s3_bucket.main.arn}/$${aws:PrincipalTag/${local.access_control_attribute_name}}/*"
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "abac_policy_to_authenticated_role" {
  role       = aws_iam_role.authenticated.name
  policy_arn = aws_iam_policy.attribute_based_bucket_access_policy.arn
}

resource "aws_cognito_identity_pool_roles_attachment" "main" {
  identity_pool_id = aws_cognito_identity_pool.main.id

  roles = {
    "authenticated" = aws_iam_role.authenticated.arn
  }
}
