#!/usr/bin/env bash
set -euo pipefail

QUEUE_NAME="${BAANK_NET_SQS_QUEUE_NAME:-${SQS_QUEUE_NAME:-auctra-baanknet-properties}}"

awslocal sqs create-queue --queue-name "${QUEUE_NAME}-dlq"
DLQ_ARN="$(awslocal sqs get-queue-attributes \
  --queue-url "$(awslocal sqs get-queue-url --queue-name "${QUEUE_NAME}-dlq" --output text)" \
  --attribute-names QueueArn \
  --query 'Attributes.QueueArn' \
  --output text)"

awslocal sqs create-queue \
  --queue-name "${QUEUE_NAME}" \
  --attributes "VisibilityTimeout=120,RedrivePolicy={\"deadLetterTargetArn\":\"${DLQ_ARN}\",\"maxReceiveCount\":\"5\"}"
