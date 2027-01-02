terraform {
  required_version = "~> 1.17.3"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "6.75.0"
    }
  }

  # The bucket and its region come from -backend-config. docs/aws.md explains the first run.
  backend "s3" {
    key          = "account/terraform.tfstate"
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

variable "alert_email" {
  description = "Where the budget alerts go."
  type        = string
}

data "aws_caller_identity" "current" {}
