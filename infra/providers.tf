terraform {
  required_version = "~> 1.12.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.74.0"
    }
  }
}

provider "aws" {
  region  = "us-east-1"
  profile = "admin"

  default_tags {
    tags = {
      s3-spa-website-with-abac = ""
    }
  }
}
