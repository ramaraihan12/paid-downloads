mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "111122223333" }
  }
  mock_resource "aws_sqs_queue" {
    defaults = { arn = "arn:aws:sqs:ap-southeast-2:111122223333:mock" }
  }
  mock_resource "aws_lambda_function" {
    defaults = { arn = "arn:aws:lambda:ap-southeast-2:111122223333:function:mock" }
  }
}

variables {
  region = "ap-southeast-2"
  dist   = "tests/sample"
}

run "bucket" {
  assert {
    condition = (
      aws_s3_bucket.files.bucket == "paid-downloads-files-111122223333" &&
      aws_s3_bucket_public_access_block.files.block_public_acls &&
      aws_s3_bucket_public_access_block.files.block_public_policy &&
      aws_s3_bucket_public_access_block.files.ignore_public_acls &&
      aws_s3_bucket_public_access_block.files.restrict_public_buckets
    )
    error_message = "The bucket must be private."
  }

  assert {
    condition = jsondecode(aws_s3_bucket_policy.files.policy).Statement == [{
      Sid       = "DenyPlainHttp"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource = [
        "arn:aws:s3:::paid-downloads-files-111122223333",
        "arn:aws:s3:::paid-downloads-files-111122223333/*",
      ]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
    error_message = "The bucket must refuse plain HTTP."
  }

  assert {
    condition = (
      length(aws_s3_bucket_lifecycle_configuration.files.rule) == 1 &&
      aws_s3_bucket_lifecycle_configuration.files.rule[0].status == "Enabled" &&
      aws_s3_bucket_lifecycle_configuration.files.rule[0].filter[0].prefix == "copies/" &&
      aws_s3_bucket_lifecycle_configuration.files.rule[0].expiration[0].days == 30
    )
    error_message = "Copies, and only copies, must expire after 30 days."
  }

  assert {
    condition = {
      for product in aws_s3_object.product :
      product.key => "${product.content_type}; ${product.content_disposition}"
      } == {
      "products/dot-grid.pdf"  = "application/pdf; attachment; filename=\"dot-grid.pdf\""
      "products/isometric.pdf" = "application/pdf; attachment; filename=\"isometric.pdf\""
    }
    error_message = "Every PDF must be published as scripts/publish-files.ts does it."
  }
}

run "worker" {
  assert {
    condition     = aws_sqs_queue.copies.visibility_timeout_seconds >= 6 * aws_lambda_function.copies.timeout
    error_message = "A message must stay hidden for at least six times the timeout of the function."
  }

  assert {
    condition = (
      jsondecode(aws_sqs_queue.copies.redrive_policy).maxReceiveCount == 3 &&
      aws_sqs_queue.failed.message_retention_seconds == 1209600
    )
    error_message = "A job must be tried three times and then kept for 14 days."
  }

  assert {
    condition = (
      aws_lambda_function.copies.role == "arn:aws:iam::111122223333:role/paid-downloads-worker" &&
      aws_lambda_function.copies.environment[0].variables == tomap({ S3_BUCKET = "paid-downloads-files-111122223333" })
    )
    error_message = "The function must use the worker role and be told the bucket only."
  }

  assert {
    condition = (
      aws_lambda_event_source_mapping.copies.function_response_types == toset(["ReportBatchItemFailures"]) &&
      length(aws_lambda_event_source_mapping.copies.scaling_config) == 0
    )
    error_message = "A failed job must not take the others with it, and an idle queue must stay cheap."
  }

  assert {
    condition = (
      aws_cloudwatch_log_group.copies.name == "/aws/lambda/${aws_lambda_function.copies.function_name}" &&
      aws_cloudwatch_log_group.copies.retention_in_days == 14
    )
    error_message = "The logs must be kept for 14 days."
  }
}
