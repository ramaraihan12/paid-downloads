terraform {
  required_version = "~> 1.17.3"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.75.0"
    }
    archive = {
      source  = "hashicorp/archive"
      version = "2.8.1"
    }
  }

  # The bucket and its region come from -backend-config.
  backend "s3" {
    key          = "shop/terraform.tfstate"
    use_lockfile = true
  }
}

provider "aws" {
  region = var.region
}

variable "region" {
  description = "The region that AWS assigned to the account."
  type        = string
  default     = "ap-southeast-2"
}

variable "dist" {
  description = "The folder that `pnpm build:aws` writes."
  type        = string
  default     = "../../../dist"
}

data "aws_caller_identity" "current" {}
