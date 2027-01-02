locals {
  account_id   = data.aws_caller_identity.current.account_id
  files_bucket = "paid-downloads-files-${local.account_id}"
  timeout      = 30
}

resource "aws_s3_bucket" "files" {
  bucket        = local.files_bucket
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "files" {
  bucket                  = aws_s3_bucket.files.bucket
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_policy" "files" {
  # S3 refuses two changes to the access settings of one bucket at the same time.
  bucket = aws_s3_bucket_public_access_block.files.bucket

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "DenyPlainHttp"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource  = ["arn:aws:s3:::${local.files_bucket}", "arn:aws:s3:::${local.files_bucket}/*"]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
  })
}

resource "aws_s3_bucket_lifecycle_configuration" "files" {
  bucket = aws_s3_bucket.files.bucket

  # The shop makes a new copy when a buyer comes back later.
  rule {
    id     = "copies"
    status = "Enabled"

    filter {
      prefix = "copies/"
    }

    expiration {
      days = 30
    }
  }
}

resource "aws_s3_object" "product" {
  for_each = fileset("${var.dist}/products", "*.pdf")

  bucket              = aws_s3_bucket.files.bucket
  key                 = "products/${each.value}"
  source              = "${var.dist}/products/${each.value}"
  etag                = filemd5("${var.dist}/products/${each.value}")
  content_type        = "application/pdf"
  content_disposition = "attachment; filename=\"${each.value}\""
}

resource "aws_sqs_queue" "failed" {
  name                      = "paid-downloads-copies-failed"
  message_retention_seconds = 14 * 24 * 60 * 60
}

resource "aws_sqs_queue" "copies" {
  name = "paid-downloads-copies"
  # AWS asks for at least six times the timeout of the function.
  visibility_timeout_seconds = 6 * local.timeout

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.failed.arn
    maxReceiveCount     = 3
  })
}

resource "aws_cloudwatch_log_group" "copies" {
  name              = "/aws/lambda/paid-downloads-copies"
  retention_in_days = 14
}

data "archive_file" "worker" {
  type        = "zip"
  source_file = "${var.dist}/worker/index.mjs"
  output_path = "${path.module}/.terraform/worker.zip"
}

resource "aws_lambda_function" "copies" {
  function_name = "paid-downloads-copies"
  # The role is in ../account, and this stack may use it but not read it.
  role             = "arn:aws:iam::${local.account_id}:role/paid-downloads-worker"
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  filename         = data.archive_file.worker.output_path
  source_code_hash = data.archive_file.worker.output_base64sha256
  memory_size      = 256
  timeout          = local.timeout

  environment {
    variables = { S3_BUCKET = aws_s3_bucket.files.bucket }
  }

  # Otherwise Lambda could create the group first, without a retention time.
  depends_on = [aws_cloudwatch_log_group.copies]
}

# No maximum_concurrency: with it, AWS keeps polling at full rate while the queue is empty.
resource "aws_lambda_event_source_mapping" "copies" {
  event_source_arn        = aws_sqs_queue.copies.arn
  function_name           = aws_lambda_function.copies.arn
  function_response_types = ["ReportBatchItemFailures"]
}
