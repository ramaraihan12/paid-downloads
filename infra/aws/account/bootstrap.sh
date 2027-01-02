#!/usr/bin/env bash
# Run it in AWS CloudShell. It makes the short-lived role that installs this stack from a laptop, so
# administrator access never leaves the browser. docs/aws.md has the steps.
set -euo pipefail

here=$(dirname "$0")
role=paid-downloads-bootstrap
account=$(aws sts get-caller-identity --query Account --output text)
boundary=arn:aws:iam::$account:policy/paid-downloads-boundary

policy() {
  # shellcheck disable=SC2016 # ${ACCOUNT_ID} is a placeholder in the files, not a variable.
  sed 's/${ACCOUNT_ID}/'"$account"'/g' "$here/$1"
}

case ${1:-} in
  create)
    if aws iam get-policy --policy-arn "$boundary" >/dev/null 2>&1; then
      # AWS keeps five versions of a policy at most.
      for version in $(aws iam list-policy-versions --policy-arn "$boundary" \
        --query 'Versions[?!IsDefaultVersion].VersionId' --output text); do
        aws iam delete-policy-version --policy-arn "$boundary" --version-id "$version"
      done
      aws iam create-policy-version --policy-arn "$boundary" --set-as-default \
        --policy-document "$(policy boundary-policy.json)" >/dev/null
    else
      aws iam create-policy --policy-name "${boundary##*/}" \
        --policy-document "$(policy boundary-policy.json)" >/dev/null
    fi

    trust='{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"AWS":"arn:aws:iam::'$account':root"},"Action":"sts:AssumeRole"}]}'
    if aws iam get-role --role-name "$role" >/dev/null 2>&1; then
      aws iam update-assume-role-policy --role-name "$role" --policy-document "$trust"
    else
      aws iam create-role --role-name "$role" --assume-role-policy-document "$trust" >/dev/null
    fi
    aws iam put-role-policy --role-name "$role" --policy-name bootstrap \
      --policy-document "$(policy bootstrap-policy.json)"
    # A new role cannot be used right away.
    sleep 10
    echo "$role is ready."
    ;;
  credentials)
    keys=$(aws sts assume-role --role-arn "arn:aws:iam::$account:role/$role" \
      --role-session-name bootstrap --duration-seconds 3600 \
      --query 'Credentials.[AccessKeyId,SecretAccessKey,SessionToken]' --output text)
    read -r id secret token <<<"$keys"
    printf 'aws_access_key_id = %s\naws_secret_access_key = %s\naws_session_token = %s\n' \
      "$id" "$secret" "$token"
    ;;
  delete)
    aws iam delete-role-policy --role-name "$role" --policy-name bootstrap
    aws iam delete-role --role-name "$role"
    echo "$role is gone, and the credentials it gave out no longer work."
    ;;
  delete-boundary)
    # The roles of the account stack depend on it, so that stack has to be destroyed first.
    for name in deploy shop worker; do
      if aws iam get-role --role-name "paid-downloads-$name" >/dev/null 2>&1; then
        echo "The role paid-downloads-$name still exists. Destroy infra/aws/account first." >&2
        exit 1
      fi
    done
    for version in $(aws iam list-policy-versions --policy-arn "$boundary" \
      --query 'Versions[?!IsDefaultVersion].VersionId' --output text); do
      aws iam delete-policy-version --policy-arn "$boundary" --version-id "$version"
    done
    aws iam delete-policy --policy-arn "$boundary"
    echo "The boundary is gone."
    ;;
  *)
    echo "usage: $0 create | credentials | delete | delete-boundary" >&2
    exit 2
    ;;
esac
