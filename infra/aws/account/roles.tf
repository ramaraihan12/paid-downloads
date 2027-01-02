# Every IAM permission of the project is in this file. The stack in ../shop refers to these roles and
# queues by name, so the role that GitHub Actions deploys with never needs to write IAM.

locals {
  # bootstrap.sh makes it. Whatever the policies below come to say, the roles cannot do more than it allows.
  boundary     = "arn:aws:iam::${local.account_id}:policy/paid-downloads-boundary"
  files_bucket = "arn:aws:s3:::paid-downloads-files-${local.account_id}"
  queue        = "arn:aws:sqs:${var.region}:${local.account_id}:paid-downloads-copies"
  function     = "arn:aws:lambda:${var.region}:${local.account_id}:function:paid-downloads-copies"
  mappings     = "arn:aws:lambda:${var.region}:${local.account_id}:event-source-mapping:*"
  log_group    = "arn:aws:logs:${var.region}:${local.account_id}:log-group:/aws/lambda/paid-downloads-copies"
}

resource "aws_iam_openid_connect_provider" "github" {
  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

# Role name => the GitHub environment that may use it.
resource "aws_iam_role" "github" {
  for_each = { deploy = "aws", shop = "aws-check" }

  name                 = "paid-downloads-${each.key}"
  permissions_boundary = local.boundary
  max_session_duration = 3600

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Federated = aws_iam_openid_connect_provider.github.arn }
      Action    = "sts:AssumeRoleWithWebIdentity"
      Condition = {
        StringEquals = {
          "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
          # The numbers are the owner's and the repository's ids. A new repository that takes over the
          # name gets other ones.
          "token.actions.githubusercontent.com:sub" = "repo:ramaraihan12@105917644/paid-downloads@1519104830:environment:${each.value}"
        }
      }
    }]
  })
}

resource "aws_iam_role_policy" "deploy" {
  name = "deploy"
  role = aws_iam_role.github["deploy"].name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # Not limited to shop/: without this permission S3 answers 403 instead of 404 for a state that
        # does not exist yet, and the first run stops there. It shows names, not contents.
        Sid      = "FindState"
        Effect   = "Allow"
        Action   = ["s3:ListBucket"]
        Resource = ["arn:aws:s3:::${local.state_bucket}"]
      },
      {
        Sid      = "KeepState"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject"]
        Resource = ["arn:aws:s3:::${local.state_bucket}/shop/terraform.tfstate"]
      },
      {
        Sid      = "LockState"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"]
        Resource = ["arn:aws:s3:::${local.state_bucket}/shop/terraform.tfstate.tflock"]
      },
      {
        Sid    = "ManageBucket"
        Effect = "Allow"
        Action = [
          "s3:CreateBucket",
          "s3:DeleteBucket",
          "s3:DeleteBucketPolicy",
          "s3:GetAccelerateConfiguration",
          "s3:GetBucketAcl",
          "s3:GetBucketCORS",
          "s3:GetBucketLogging",
          "s3:GetBucketObjectLockConfiguration",
          "s3:GetBucketPolicy",
          "s3:GetBucketPublicAccessBlock",
          "s3:GetBucketRequestPayment",
          "s3:GetBucketVersioning",
          "s3:GetBucketWebsite",
          "s3:GetEncryptionConfiguration",
          "s3:GetLifecycleConfiguration",
          "s3:GetReplicationConfiguration",
          "s3:ListBucket",
          "s3:ListBucketVersions",
          "s3:ListTagsForResource",
          "s3:PutBucketPolicy",
          "s3:PutBucketPublicAccessBlock",
          "s3:PutLifecycleConfiguration",
        ]
        Resource = [local.files_bucket]
      },
      {
        Sid      = "PublishProducts"
        Effect   = "Allow"
        Action   = ["s3:GetObject", "s3:GetObjectTagging", "s3:PutObject"]
        Resource = ["${local.files_bucket}/products/*"]
      },
      {
        # A bucket has to be empty before it can be deleted, copies included.
        Sid      = "EmptyBucket"
        Effect   = "Allow"
        Action   = ["s3:DeleteObject", "s3:DeleteObjectVersion"]
        Resource = ["${local.files_bucket}/*"]
      },
      {
        Sid    = "ManageQueues"
        Effect = "Allow"
        Action = [
          "sqs:CreateQueue",
          "sqs:DeleteQueue",
          "sqs:GetQueueAttributes",
          "sqs:ListQueueTags",
          "sqs:SetQueueAttributes",
        ]
        Resource = [local.queue, "${local.queue}-failed"]
      },
      {
        Sid    = "ManageFunction"
        Effect = "Allow"
        Action = [
          "lambda:CreateFunction",
          "lambda:DeleteFunction",
          "lambda:GetFunction",
          "lambda:GetFunctionCodeSigningConfig",
          "lambda:GetFunctionConfiguration",
          "lambda:ListVersionsByFunction",
          "lambda:UpdateFunctionCode",
          "lambda:UpdateFunctionConfiguration",
        ]
        Resource = [local.function]
      },
      {
        # This action takes no resource, so the condition is what limits it to one function.
        Sid       = "CreateMapping"
        Effect    = "Allow"
        Action    = ["lambda:CreateEventSourceMapping"]
        Resource  = ["*"]
        Condition = { ArnEquals = { "lambda:FunctionArn" = local.function } }
      },
      {
        # AWS picks the id of a mapping, so its ARN is not known in advance.
        Sid       = "ManageMapping"
        Effect    = "Allow"
        Action    = ["lambda:DeleteEventSourceMapping", "lambda:UpdateEventSourceMapping"]
        Resource  = [local.mappings]
        Condition = { ArnEquals = { "lambda:FunctionArn" = local.function } }
      },
      {
        # Without that condition. Tags do not support it, and a mapping that is gone has no function to
        # compare, while Terraform reads it until AWS says that it does not exist.
        Sid      = "ReadMapping"
        Effect   = "Allow"
        Action   = ["lambda:GetEventSourceMapping", "lambda:ListTags"]
        Resource = [local.function, local.mappings]
      },
      {
        Sid    = "ManageLogGroup"
        Effect = "Allow"
        Action = [
          "logs:CreateLogGroup",
          "logs:DeleteLogGroup",
          "logs:ListTagsForResource",
          "logs:PutRetentionPolicy",
        ]
        # Some of these actions check the ARN with the :* at the end and some without it.
        Resource = [local.log_group, "${local.log_group}:*"]
      },
      {
        # This action takes no resource. It shows the names of the account's log groups.
        Sid      = "FindLogGroup"
        Effect   = "Allow"
        Action   = ["logs:DescribeLogGroups"]
        Resource = ["*"]
      },
      {
        Sid       = "GiveWorkerItsRole"
        Effect    = "Allow"
        Action    = ["iam:PassRole"]
        Resource  = [aws_iam_role.worker.arn]
        Condition = { StringEquals = { "iam:PassedToService" = "lambda.amazonaws.com" } }
      },
    ]
  })
}

resource "aws_iam_role_policy" "shop" {
  name = "shop"
  role = aws_iam_role.github["shop"].name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ReadCopies"
        Effect   = "Allow"
        Action   = ["s3:GetObject"]
        Resource = ["${local.files_bucket}/copies/*"]
      },
      {
        Sid      = "AskForCopies"
        Effect   = "Allow"
        Action   = ["sqs:SendMessage"]
        Resource = [local.queue]
      },
    ]
  })
}

resource "aws_iam_role" "worker" {
  name                 = "paid-downloads-worker"
  permissions_boundary = local.boundary

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "worker" {
  name = "worker"
  role = aws_iam_role.worker.name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "ReadProducts"
        Effect   = "Allow"
        Action   = ["s3:GetObject"]
        Resource = ["${local.files_bucket}/products/*"]
      },
      {
        Sid      = "WriteCopies"
        Effect   = "Allow"
        Action   = ["s3:PutObject"]
        Resource = ["${local.files_bucket}/copies/*"]
      },
      {
        Sid      = "TakeJobs"
        Effect   = "Allow"
        Action   = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes"]
        Resource = [local.queue]
      },
      {
        Sid      = "WriteLogs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["${local.log_group}:*"]
      },
    ]
  })
}
