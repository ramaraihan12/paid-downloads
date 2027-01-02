# The AWS environment

This has never run on AWS. CI installs and removes both stacks on an emulator, with most of the steps below. The workflow has been checked by linters and has not run yet. [What the emulator shows](#what-the-emulator-shows) lists what that leaves open.

The demo does not use any of this. It runs on Vercel, with Backblaze B2 for the files. On AWS the shop gets its files from S3, and a Lambda function makes the personal copies.

```mermaid
flowchart LR
  shop[Shop] -- "1. order number and paper" --> queue[SQS queue]
  queue --> worker[Lambda function]
  products[("S3: products/")] -- "2. original" --> worker
  worker -- "3. stamped copy" --> copies[("S3: copies/")]
  copies -- "4. link for 60 seconds" --> buyer[Buyer]
  queue -. "after three failed tries" .-> failed[SQS queue for failed jobs]
```

## What gets made

`infra/aws/account` is installed once, from a laptop:

- A budget that sends an email at $1 and at $5 of usage in a month, before credits. It only warns. It stops nothing.
- A block on public S3 access for the whole account.
- A bucket for the Terraform state. Old versions stay for 90 days.
- GitHub as an identity provider, so that no AWS key is stored in GitHub.
- Three roles, which hold every permission of the project.

`infra/aws/shop` is installed and removed by the `aws` workflow, as often as you like:

- A private bucket with the papers and the copies. Copies are deleted after 30 days.
- A queue for the copies, and one that keeps failed jobs for 14 days.
- The Lambda function, its trigger, and its log, which is kept for 14 days.

| Role                    | Who can use it                                                | What it may do                                                                                       |
| ----------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `paid-downloads-deploy` | Jobs of this repository in the GitHub environment `aws`       | Manage the resources in the second list, keep that stack's state, and hand the worker role to Lambda |
| `paid-downloads-shop`   | Jobs of this repository in the GitHub environment `aws-check` | Read `copies/` and send a message to the queue                                                       |
| `paid-downloads-worker` | Lambda                                                        | Read `products/`, write `copies/`, take messages from the queue, write its log                       |

None of them can change IAM. All three also have a permissions boundary, `paid-downloads-boundary`. It allows nothing outside the project's two buckets, two queues, function and log, whatever a role's own policy says. Billing, account plans and organizations are not in it.

## Install it for the first time

You need Terraform 1.17.3 on your laptop and an AWS account on the Free plan. The commands are for bash. In PowerShell, write `$env:NAME = "value"` instead of `export NAME=value`.

### 1. Check the plan

Open [CloudShell](https://console.aws.amazon.com/cloudshell/home) in the browser and run:

```bash
aws freetier get-account-plan-state --region us-east-1
```

Stop here unless `accountPlanType` is `FREE`. On the Free plan AWS charges nothing, and the account closes when the credits or the six months run out. On the Paid plan it charges the card. An upgrade cannot be undone, so never accept one. Joining AWS Organizations or setting up AWS Control Tower upgrades the account without asking, so do neither.

### 2. Get credentials for an hour

Still in CloudShell. Add `--branch aws-environment` to the first line if that branch is not merged yet.

```bash
git clone https://github.com/ramaraihan12/paid-downloads
cd paid-downloads/infra/aws/account
bash bootstrap.sh create
bash bootstrap.sh credentials
```

This makes the boundary and a role called `paid-downloads-bootstrap`. The last command prints three lines. Put them in `~/.aws/credentials` on your laptop, under this heading:

```ini
[paid-downloads]
```

They stop working after an hour. For new ones, run `bash bootstrap.sh credentials` again. With the AWS CLI on your laptop, they can also run the check from step 1.

Administrator access stays in the browser. The credentials on the laptop can only manage what the `account` stack contains. They can rewrite the policies of the three roles, but they cannot make a role without the boundary, or change or remove the boundary. So they cannot give themselves, or any role, access to billing or to the rest of the account.

### 3. Install the account stack

On your laptop. The bucket for the state does not exist yet, so the state starts in a local file and moves afterwards. For that, make a file `infra/aws/account/backend_override.tf`. Git ignores it, and the state file too.

```hcl
terraform {
  backend "local" {}
}
```

```bash
cd infra/aws/account
export AWS_PROFILE=paid-downloads
export TF_VAR_region=ap-southeast-2          # the region of the account
export TF_VAR_alert_email=you@example.com    # where the budget emails go
terraform init
terraform apply
```

Then move the state. Replace `ACCOUNT_ID` with the number of the account.

```bash
rm backend_override.tf
terraform init -migrate-state -backend-config="bucket=paid-downloads-state-ACCOUNT_ID" -backend-config="region=ap-southeast-2"
terraform plan
rm terraform.tfstate*
```

The plan has to say `No changes`. Only then delete the local file.

### 4. Put the credentials away

In CloudShell, run `bash bootstrap.sh delete`. The role is gone and the credentials stop working. The boundary stays, because the three roles need it. Remove the `[paid-downloads]` lines from your laptop.

### 5. Set up GitHub

In the settings of the repository:

- Environments: `aws` and `aws-check`. For both, allow deployments from the `main` branch only. Add yourself as a required reviewer of `aws` if you want to approve each run.
- Actions secret `AWS_ACCOUNT_ID`: the number of the account. As a secret it is masked in the public logs.
- Actions variable `AWS_REGION`: the region of the account.

AWS checks the repository and the environment. GitHub checks the branch. A pull request from a fork gets neither the environment nor an identity token.

## Deploy

Run the `aws` workflow on `main` with `deploy`. It has three jobs:

1. `build` bundles the function and the papers. It has no access to AWS.
2. `terraform` plans, applies that plan, and plans again. The second plan has to be empty.
3. `check` uses the shop's role. It asks for a copy through the queue, downloads it, tries what the role must not do, then builds the shop and buys a paper in Chromium.

If AWS refuses something the deploy role should be able to do, add it to `infra/aws/account/roles.tf` and repeat steps 2 to 4 without the local state: run `terraform init` with the two `-backend-config` options, then `terraform apply`.

If a run was cancelled or timed out, the next one may say that the state is locked. Make sure that no run is going on, delete `shop/terraform.tfstate.tflock` from the state bucket in the S3 console, and run it again.

## Check it

- The last run of the workflow is green, `check` included.
- The queue `paid-downloads-copies-failed` is empty. A message in it is a job that failed three times. The log group `/aws/lambda/paid-downloads-copies` has the name of the error.
- The credits and the end date: the command from step 1.

## Close it

The order matters. The `account` stack holds the role that removes the `shop` stack.

1. Run the `aws` workflow with `destroy`. This deletes the copies as well. Go on only when the run is green, because the later steps delete what Terraform knows about the `shop` stack.
2. Get credentials again, as in step 2 of the installation.
3. Bring the state back to your laptop, with the same three `export` lines as before:

   ```bash
   cd infra/aws/account
   terraform init -backend-config="bucket=paid-downloads-state-ACCOUNT_ID" -backend-config="region=ap-southeast-2"
   ```

   Make `backend_override.tf` again, with the same content as before, and run `terraform init -migrate-state`. Answer `yes`. Then run `terraform plan`. Go on only when it says `No changes`.

4. In the S3 console, select the bucket `paid-downloads-state-ACCOUNT_ID` and choose Empty. This deletes all versions. Terraform refuses to delete a bucket that still has any.
5. Run `terraform destroy`. The bucket goes with it.
6. In CloudShell, run `bash bootstrap.sh delete` and then `bash bootstrap.sh delete-boundary`. The second one refuses while one of the three roles still exists.
7. Remove the `[paid-downloads]` lines, `backend_override.tf` and `terraform.tfstate*` from your laptop.
8. On GitHub, delete the secret, the variable and both environments.
9. Make sure nothing is left. In CloudShell, each of these should print nothing or an empty list:

   ```bash
   aws s3 ls
   aws sqs list-queues
   aws lambda list-functions --query 'Functions[].FunctionName'
   aws logs describe-log-groups --log-group-name-prefix /aws/lambda/paid-downloads
   aws iam list-open-id-connect-providers
   aws iam list-roles --query "Roles[?starts_with(RoleName, 'paid-downloads')].RoleName"
   aws iam list-policies --scope Local --query 'Policies[].PolicyName'
   ```

10. At [settings.aws.com](https://settings.aws.com), close the project and then the account. AWS keeps a closed project for 90 days, in which it can be reopened, and then deletes it.

## If the Free plan ends first

The Free plan ends six months after signing up, or when the credits are used up. AWS then closes the account by itself and deletes what is in it 90 days later. The demo keeps working, because it never used AWS. Do step 8, and change the README to say that the AWS environment is gone.

## What the emulator shows

`infra/aws/emulator.sh` runs both stacks against [moto](https://github.com/getmoto/moto) in Docker. The `aws-emulator` job in CI runs it on every pull request. It needs no account, and it is made so that it cannot reach AWS.

| It shows                                                                                                   | It does not show                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Both stacks install, and a second plan is empty                                                            | The budget, which it cannot read back, and the policies that refuse plain HTTP. The script leaves both out                                                        |
| The shop stack can be destroyed and installed again                                                        | That the deploy role's permissions are enough on AWS. The script installs with full access                                                                        |
| The state moves from the laptop to the bucket and back, and `bootstrap.sh` makes and removes its role      | Conditions in policies, permissions boundaries, and the restrictions AWS puts on Free plan accounts                                                               |
| A message in the queue starts the function from Terraform's zip on Node 24, and the copy can be downloaded | Real SQS: retries, the queue for failed jobs, and partial failures. The script ignores differences in the retry rule. The function also runs on x86, not on arm64 |
| Each role is allowed or refused the right files in S3                                                      | The roles' rules for queues, functions and logs. The emulator does not compare the resource there                                                                 |
|                                                                                                            | Signing in from GitHub, quotas, prices, and how long AWS takes to apply a change                                                                                  |
