mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "111122223333" }
  }
  mock_resource "aws_iam_openid_connect_provider" {
    defaults = {
      arn = "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com"
    }
  }
  # The three roles share it. Only the deploy role's PassRole refers to one, the worker's.
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::111122223333:role/paid-downloads-worker" }
  }
}

variables {
  region      = "ap-southeast-2"
  alert_email = "alerts@example.com"
}

run "trust" {
  assert {
    condition = { for name, role in aws_iam_role.github : role.name => jsondecode(role.assume_role_policy).Statement } == {
      for name, environment in { deploy = "aws", shop = "aws-check" } : "paid-downloads-${name}" => [{
        Effect    = "Allow"
        Principal = { Federated = "arn:aws:iam::111122223333:oidc-provider/token.actions.githubusercontent.com" }
        Action    = "sts:AssumeRoleWithWebIdentity"
        Condition = {
          StringEquals = {
            "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com"
            "token.actions.githubusercontent.com:sub" = "repo:ramaraihan12@105917644/paid-downloads@1519104830:environment:${environment}"
          }
        }
      }]
    }
    error_message = "Each GitHub role must trust exactly one environment of this repository."
  }

  assert {
    condition = jsondecode(aws_iam_role.worker.assume_role_policy).Statement == [{
      Effect    = "Allow"
      Principal = { Service = "lambda.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
    error_message = "Only Lambda may use the worker role."
  }

  assert {
    condition = alltrue([
      for role in concat(values(aws_iam_role.github), [aws_iam_role.worker]) :
      !strcontains(role.assume_role_policy, "*")
    ]) && alltrue([for role in aws_iam_role.github : role.max_session_duration == 3600])
    error_message = "No wildcard in who may use a role, and no session over an hour."
  }
}

run "permissions" {
  assert {
    condition = alltrue(flatten([
      for policy in [aws_iam_role_policy.deploy, aws_iam_role_policy.shop, aws_iam_role_policy.worker] : [
        for statement in jsondecode(policy.policy).Statement :
        statement.Effect == "Allow" && alltrue([for action in statement.Action : !strcontains(action, "*")])
      ]
    ]))
    error_message = "Every action must be spelled out."
  }

  assert {
    condition = [
      for statement in jsondecode(aws_iam_role_policy.deploy.policy).Statement : statement
      if anytrue([for action in statement.Action : startswith(action, "iam:") || startswith(action, "sts:")])
      ] == [{
        Sid       = "GiveWorkerItsRole"
        Effect    = "Allow"
        Action    = ["iam:PassRole"]
        Resource  = ["arn:aws:iam::111122223333:role/paid-downloads-worker"]
        Condition = { StringEquals = { "iam:PassedToService" = "lambda.amazonaws.com" } }
    }]
    error_message = "The deploy role may hand the worker role to Lambda and do nothing else in IAM."
  }

  assert {
    condition = toset(flatten(jsondecode(aws_iam_role_policy.deploy.policy).Statement[*].Resource)) == toset([
      "*",
      "arn:aws:s3:::paid-downloads-state-111122223333",
      "arn:aws:s3:::paid-downloads-state-111122223333/shop/terraform.tfstate",
      "arn:aws:s3:::paid-downloads-state-111122223333/shop/terraform.tfstate.tflock",
      "arn:aws:s3:::paid-downloads-files-111122223333",
      "arn:aws:s3:::paid-downloads-files-111122223333/*",
      "arn:aws:s3:::paid-downloads-files-111122223333/products/*",
      "arn:aws:sqs:ap-southeast-2:111122223333:paid-downloads-copies",
      "arn:aws:sqs:ap-southeast-2:111122223333:paid-downloads-copies-failed",
      "arn:aws:lambda:ap-southeast-2:111122223333:function:paid-downloads-copies",
      "arn:aws:lambda:ap-southeast-2:111122223333:event-source-mapping:*",
      "arn:aws:logs:ap-southeast-2:111122223333:log-group:/aws/lambda/paid-downloads-copies",
      "arn:aws:logs:ap-southeast-2:111122223333:log-group:/aws/lambda/paid-downloads-copies:*",
      "arn:aws:iam::111122223333:role/paid-downloads-worker",
    ])
    error_message = "The deploy role reaches something it should not, or misses something."
  }

  assert {
    condition = {
      for statement in jsondecode(aws_iam_role_policy.deploy.policy).Statement :
      join(",", statement.Action) => jsonencode(try(statement.Condition, null)) if contains(statement.Resource, "*")
      } == {
      "lambda:CreateEventSourceMapping" = jsonencode({
        ArnEquals = {
          "lambda:FunctionArn" = "arn:aws:lambda:ap-southeast-2:111122223333:function:paid-downloads-copies"
        }
      })
      "logs:DescribeLogGroups" = "null"
    }
    error_message = "Only the two actions that take no resource may have a * for it."
  }

  assert {
    condition = {
      for statement in jsondecode(aws_iam_role_policy.shop.policy).Statement :
      join(",", statement.Action) => join(",", statement.Resource)
      } == {
      "s3:GetObject"    = "arn:aws:s3:::paid-downloads-files-111122223333/copies/*"
      "sqs:SendMessage" = "arn:aws:sqs:ap-southeast-2:111122223333:paid-downloads-copies"
    }
    error_message = "The shop may read copies and ask for them, nothing else."
  }

  assert {
    condition = {
      for statement in jsondecode(aws_iam_role_policy.worker.policy).Statement :
      join(",", statement.Action) => join(",", statement.Resource)
      } == {
      "s3:GetObject"                                                = "arn:aws:s3:::paid-downloads-files-111122223333/products/*"
      "s3:PutObject"                                                = "arn:aws:s3:::paid-downloads-files-111122223333/copies/*"
      "sqs:ReceiveMessage,sqs:DeleteMessage,sqs:GetQueueAttributes" = "arn:aws:sqs:ap-southeast-2:111122223333:paid-downloads-copies"
      "logs:CreateLogStream,logs:PutLogEvents"                      = "arn:aws:logs:ap-southeast-2:111122223333:log-group:/aws/lambda/paid-downloads-copies:*"
    }
    error_message = "The worker reads products, writes copies, takes jobs, and logs, nothing else."
  }

  assert {
    condition = (
      aws_iam_role_policy.deploy.role == "paid-downloads-deploy" &&
      aws_iam_role_policy.shop.role == "paid-downloads-shop" &&
      aws_iam_role_policy.worker.role == "paid-downloads-worker"
    )
    error_message = "A policy is attached to the wrong role."
  }
}

run "boundary" {
  assert {
    condition = alltrue([
      for role in concat(values(aws_iam_role.github), [aws_iam_role.worker]) :
      role.permissions_boundary == "arn:aws:iam::111122223333:policy/paid-downloads-boundary"
    ])
    error_message = "Every role must have the boundary."
  }

  # The boundary may use a wildcard, but only inside a service that the roles need.
  assert {
    condition = alltrue(flatten([
      for statement in jsondecode(replace(file("boundary-policy.json"), "$${ACCOUNT_ID}", local.account_id)).Statement : [
        for action in flatten([statement.Action]) :
        contains(["s3", "sqs", "lambda", "logs"], split(":", action)[0]) || (
          action == "iam:PassRole" && statement.Resource == aws_iam_role.worker.arn
        )
      ]
    ]))
    error_message = "The boundary must keep the roles out of billing, organizations, account plans, and IAM."
  }

  assert {
    condition = alltrue(flatten([
      for statement in jsondecode(replace(file("boundary-policy.json"), "$${ACCOUNT_ID}", local.account_id)).Statement : [
        for resource in flatten([statement.Resource]) :
        strcontains(resource, ":paid-downloads-") || strcontains(resource, "/paid-downloads-") ||
        resource == "arn:aws:lambda:*:${local.account_id}:event-source-mapping:*" ||
        contains(["lambda:CreateEventSourceMapping", "logs:DescribeLogGroups"], try(tostring(statement.Action), ""))
      ]
    ]))
    error_message = "The boundary must name the project's own resources."
  }
}

run "bootstrap" {
  assert {
    condition = alltrue(flatten([
      for statement in jsondecode(replace(file("bootstrap-policy.json"), "$${ACCOUNT_ID}", local.account_id)).Statement : [
        for action in statement.Action :
        !strcontains(action, "*") && (
          contains(["iam", "s3", "budgets"], split(":", action)[0]) || action == "freetier:GetAccountPlanState"
        )
      ]
    ]))
    error_message = "The bootstrap role must not reach billing, organizations, or the plan of the account."
  }

  assert {
    condition = alltrue(flatten([
      for statement in jsondecode(replace(file("bootstrap-policy.json"), "$${ACCOUNT_ID}", local.account_id)).Statement : [
        for action in statement.Action :
        can(regex("^iam:(Get|List)|OpenIDConnectProvider", action)) || (
          can(regex("^iam:(Create|Update|Delete)Role$|^iam:(Put|Delete)RolePolicy$|^iam:UpdateAssumeRolePolicy$", action)) &&
          try(statement.Condition.StringEquals["iam:PermissionsBoundary"], "") == local.boundary
        ) if startswith(action, "iam:")
      ]
    ]))
    error_message = "The bootstrap role may only write roles that have the boundary, and never the boundary itself."
  }

  assert {
    condition = alltrue(flatten([
      for statement in jsondecode(replace(file("bootstrap-policy.json"), "$${ACCOUNT_ID}", local.account_id)).Statement : [
        for resource in flatten([statement.Resource]) : contains([
          "arn:aws:iam::${local.account_id}:role/paid-downloads-deploy",
          "arn:aws:iam::${local.account_id}:role/paid-downloads-shop",
          "arn:aws:iam::${local.account_id}:role/paid-downloads-worker",
        ], resource) if can(regex("Role", join(",", statement.Action)))
      ]
    ]))
    error_message = "The bootstrap role must not be able to change itself."
  }
}

run "account" {
  assert {
    condition = (
      aws_budgets_budget.monthly.limit_amount == "5" &&
      aws_budgets_budget.monthly.time_unit == "MONTHLY" &&
      !aws_budgets_budget.monthly.cost_types[0].include_credit &&
      toset(aws_budgets_budget.monthly.notification[*].threshold) == toset([20, 100]) &&
      alltrue([
        for alert in aws_budgets_budget.monthly.notification :
        alert.notification_type == "ACTUAL" && alert.subscriber_email_addresses == toset(["alerts@example.com"])
      ])
    )
    error_message = "The budget must warn at $1 and $5 of usage a month, before credits."
  }

  assert {
    condition = alltrue(flatten([
      for block in [aws_s3_account_public_access_block.account, aws_s3_bucket_public_access_block.state] : [
        block.block_public_acls, block.block_public_policy, block.ignore_public_acls, block.restrict_public_buckets
      ]
    ]))
    error_message = "Nothing in this account may be public."
  }

  assert {
    condition = (
      aws_s3_bucket_versioning.state.versioning_configuration[0].status == "Enabled" &&
      aws_s3_bucket_lifecycle_configuration.state.rule[0].status == "Enabled" &&
      aws_s3_bucket_lifecycle_configuration.state.rule[0].noncurrent_version_expiration[0].noncurrent_days == 90
    )
    error_message = "The state bucket must keep old versions for 90 days."
  }

  assert {
    condition = jsondecode(aws_s3_bucket_policy.state.policy).Statement == [{
      Sid       = "DenyPlainHttp"
      Effect    = "Deny"
      Principal = "*"
      Action    = "s3:*"
      Resource = [
        "arn:aws:s3:::paid-downloads-state-111122223333",
        "arn:aws:s3:::paid-downloads-state-111122223333/*",
      ]
      Condition = { Bool = { "aws:SecureTransport" = "false" } }
    }]
    error_message = "The state bucket must refuse plain HTTP."
  }
}
