#!/usr/bin/env bash
# Runs both stacks against moto, an emulator of AWS: install, one paid copy through the queue and the
# real Lambda bundle, destroy, install again, remove everything. Nothing here can reach AWS.
# Needs Docker, Terraform, the AWS CLI, `pnpm install` and `pnpm build:aws`.
set -euo pipefail
cd "$(dirname "$0")/../.."

moto=motoserver/moto:5.2.7@sha256:9d6a02f85c40484818cece7a5f54cb27ca4a5eabcfe395c8da1462dcd4997219
# The Lambda runtime for Node 24, repackaged so that it can be started for a single event.
runtime=ghcr.io/shogo82148/lambda-nodejs:24@sha256:f05a1f9ea3349b9116ed856ce1a607ff0fd9ca1b1b5103cef9d71a0155cc7480
name=paid-downloads-moto
server=http://127.0.0.1:5005
account=123456789012

work=$(mktemp -d)
clean() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap clean EXIT

unset AWS_PROFILE AWS_SESSION_TOKEN NO_PROXY no_proxy
export AWS_ACCESS_KEY_ID=fake AWS_SECRET_ACCESS_KEY=fake
# Git Bash on Windows takes a key that starts with a slash for a path, and rewrites it.
export MSYS2_ENV_CONV_EXCL=AWS_SECRET_ACCESS_KEY
export AWS_REGION=ap-southeast-2 AWS_DEFAULT_REGION=ap-southeast-2
# aws.test does not exist. Every request for it goes to the emulator, whatever is put before the name.
export AWS_ENDPOINT_URL=http://aws.test HTTP_PROXY=$server http_proxy=$server
# Some versions of the AWS CLI ignore that address for some services and call AWS over HTTPS, so HTTPS
# leads nowhere. Only `terraform init` may use it, to download the providers.
closed=http://127.0.0.1:9
export HTTPS_PROXY=$closed https_proxy=$closed
export TF_IN_AUTOMATION=1 TF_INPUT=0 TF_VAR_alert_email=alerts@example.com TF_VAR_dist=$PWD/dist

step() { printf '\n== %s\n' "$*"; }
# Prints a line per change instead of the whole plan.
tf() {
  local stack=$1 https=$closed
  shift
  [ "$1" != init ] || https=
  HTTPS_PROXY=$https https_proxy=$https terraform -chdir="$work/$stack" "$@" -no-color >"$work/log" 2>&1 || {
    cat "$work/log"
    return 1
  }
  grep -E '^(Apply|Destroy) complete|^No changes' "$work/log" || true
}
backend=(-backend-config="bucket=paid-downloads-state-$account" -backend-config="region=$AWS_REGION"
  -backend-config=use_path_style=true)

step 'start the emulator'
docker rm -f "$name" >/dev/null 2>&1 || true
docker network inspect "$name" >/dev/null 2>&1 || docker network create "$name" >/dev/null
docker pull -q "$runtime"
docker tag "$runtime" "$name-runtime:24"
docker pull -q busybox
# The socket lets the emulator start the Lambda function in a container of its own.
MSYS_NO_PATHCONV=1 docker run -d --name "$name" --network "$name" -p 127.0.0.1:5005:5000 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -e MOTO_DOCKER_NETWORK_NAME="$name" -e MOTO_DOCKER_LAMBDA_IMAGE="$name-runtime:24" \
  -e S3_IGNORE_SUBDOMAIN_BUCKETNAME=true "$moto"
for _ in {1..30}; do
  curl -fs -o /dev/null "$server/moto-api/" && break
  sleep 1
done

# The stacks run from a copy, so none of this can end up in the real ones.
cp -R infra/aws/account infra/aws/shop "$work"
rm -rf "$work"/*/.terraform
for stack in account shop; do
  cat >"$work/$stack/emulator_override.tf" <<'TF'
provider "aws" {
  s3_use_path_style = true
}
TF
done
# The emulator cannot read budget alerts back. It also ignores conditions, so to it the policy that
# refuses plain HTTP refuses everything.
cat >>"$work/account/emulator_override.tf" <<'TF'
resource "aws_budgets_budget" "monthly" {
  count = 0
}
resource "aws_s3_bucket_policy" "state" {
  count = 0
}
TF
# It returns the redrive policy with other spaces, which looks like a change.
cat >>"$work/shop/emulator_override.tf" <<'TF'
resource "aws_s3_bucket_policy" "files" {
  count = 0
}
resource "aws_sqs_queue" "copies" {
  lifecycle {
    ignore_changes = [redrive_policy]
  }
}
TF

step 'install the account stack, then move its state into the bucket it made'
bash "$work/account/bootstrap.sh" create
printf 'terraform {\n  backend "local" {}\n}\n' >"$work/account/backend_override.tf"
tf account init
tf account apply -auto-approve
rm "$work/account/backend_override.tf"
tf account init -migrate-state -force-copy "${backend[@]}"
tf account plan -detailed-exitcode

step 'install the shop stack'
tf shop init "${backend[@]}"
tf shop apply -auto-approve
tf shop plan -detailed-exitcode

step 'send a job through the queue and download the copy'
files=paid-downloads-files-$account
S3_BUCKET=$files S3_ENDPOINT=$server S3_REGION=$AWS_REGION \
  S3_ACCESS_KEY_ID=fake S3_SECRET_ACCESS_KEY=fake \
  COPIES_S3_ACCESS_KEY_ID=fake COPIES_S3_SECRET_ACCESS_KEY=fake \
  COPIES_QUEUE_URL=$server/$account/paid-downloads-copies AWS_ENDPOINT_URL=$server \
  pnpm exec vitest run tests/aws.test.ts -t 'gets a personal copy from the Lambda function'

step 'try what each role may do with files'
# For the other services the emulator does not look at the resource, so it cannot judge those rules.
printf '[default]\ns3 =\n  addressing_style = path\n' >"$work/config"
export AWS_CONFIG_FILE=$work/config
copy=$(aws s3api list-objects-v2 --bucket "$files" --prefix copies/ --query 'Contents[0].Key' --output text)
for role in deploy shop worker; do
  keys=$(aws sts assume-role --role-arn "arn:aws:iam::$account:role/paid-downloads-$role" \
    --role-session-name emulator --output text \
    --query 'Credentials.[AccessKeyId,SecretAccessKey,SessionToken]')
  echo "$keys" >"$work/$role.keys"
done
enforce() { curl -fsS -o /dev/null -H 'Content-Type: text/plain' -d "$1" "$server/moto-api/reset-auth"; }
enforce 0
while read -r expected role call bucket key; do
  read -r id secret token <"$work/$role.keys"
  args=(--bucket "paid-downloads-$bucket-$account")
  [ -z "$key" ] || args+=(--key "$key")
  [ "$call" != get-object ] || args+=("$work/object")
  if AWS_ACCESS_KEY_ID=$id AWS_SECRET_ACCESS_KEY=$secret AWS_SESSION_TOKEN=$token \
    aws s3api "$call" "${args[@]}" >"$work/log" 2>&1 </dev/null; then
    result=allowed
  elif grep -q AccessDenied "$work/log"; then
    result=denied
  else
    result=broken
  fi
  echo "$result: $role $call $bucket $key"
  [ "$result" = "$expected" ] || { cat "$work/log"; echo "expected: $expected"; exit 1; }
done <<CALLS
allowed shop get-object files $copy
denied shop put-object files $copy
denied shop delete-object files $copy
denied shop get-object files products/isometric.pdf
denied shop put-object files products/isometric.pdf
denied shop list-objects-v2 files
denied shop get-object state shop/terraform.tfstate
allowed worker get-object files products/isometric.pdf
allowed worker put-object files $copy
denied worker get-object files $copy
denied worker delete-object files $copy
denied worker put-object files products/isometric.pdf
denied worker get-object state shop/terraform.tfstate
allowed deploy get-object files products/isometric.pdf
allowed deploy get-object state shop/terraform.tfstate
denied deploy get-object files $copy
denied deploy put-object files $copy
denied deploy get-object state account/terraform.tfstate
denied deploy put-object state account/terraform.tfstate
CALLS
enforce inf

step 'destroy the shop stack, copies included, and install it again'
tf shop destroy -auto-approve
tf shop apply -auto-approve
tf shop plan -detailed-exitcode

step 'remove everything'
tf shop destroy -auto-approve
printf 'terraform {\n  backend "local" {}\n}\n' >"$work/account/backend_override.tf"
tf account init -migrate-state -force-copy
# `terraform destroy` refuses a bucket that still has old versions. On AWS the console empties it.
state=paid-downloads-state-$account
versions=$(aws s3api list-object-versions --bucket "$state" --output text \
  --query '[Versions,DeleteMarkers][][].[Key,VersionId]' | tr -d '\r')
while read -r key version; do
  aws s3api delete-object --bucket "$state" --key "$key" --version-id "$version" >/dev/null </dev/null
done <<<"$versions"
tf account destroy -auto-approve
bash "$work/account/bootstrap.sh" delete
bash "$work/account/bootstrap.sh" delete-boundary
