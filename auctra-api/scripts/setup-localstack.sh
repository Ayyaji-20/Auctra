#!/usr/bin/env bash
set -e

ENDPOINT="${AWS_ENDPOINT_URL:-http://localhost:4566}"
REGION="${AWS_REGION:-ap-south-1}"

echo "[LocalStack Setup] Connecting to endpoint: ${ENDPOINT} (region: ${REGION})"

export AWS_ACCESS_KEY_ID="${AWS_ACCESS_KEY_ID:-test}"
export AWS_SECRET_ACCESS_KEY="${AWS_SECRET_ACCESS_KEY:-test}"

# 1. S3 Storage Bucket
echo "[S3] Ensuring bucket auctra-storage..."
aws s3 mb "s3://auctra-storage" --endpoint-url "$ENDPOINT" --region "$REGION" 2>/dev/null || true

# Helper to create SQS queue with DLQ
create_queue_with_dlq() {
  local QUEUE="$1"
  echo "[SQS] Ensuring queue: ${QUEUE} with DLQ: ${QUEUE}-dlq..."

  aws sqs create-queue --queue-name "${QUEUE}-dlq" --endpoint-url "$ENDPOINT" --region "$REGION" >/dev/null

  local DLQ_URL
  DLQ_URL=$(aws sqs get-queue-url --queue-name "${QUEUE}-dlq" --endpoint-url "$ENDPOINT" --region "$REGION" --output text | tr -d '\r')

  local DLQ_ARN
  DLQ_ARN=$(aws sqs get-queue-attributes --queue-url "$DLQ_URL" --attribute-names QueueArn --endpoint-url "$ENDPOINT" --region "$REGION" --query "Attributes.QueueArn" --output text | tr -d '\r')

  local ATTRS_JSON
  ATTRS_JSON=$(printf '{"VisibilityTimeout":"120","RedrivePolicy":"{\\"deadLetterTargetArn\\":\\"%s\\",\\"maxReceiveCount\\":\\"5\\"}"}' "$DLQ_ARN")

  aws sqs create-queue \
    --queue-name "$QUEUE" \
    --attributes "$ATTRS_JSON" \
    --endpoint-url "$ENDPOINT" \
    --region "$REGION" >/dev/null
}

# 2. Newsletter SQS Queues
create_queue_with_dlq "newsletter-processing-queue"
create_queue_with_dlq "newsletter-email-queue"

# 3. Scraper SQS Queues, one per source (so everything shows together in LocalStack Desktop)
create_queue_with_dlq "auctra-baanknet-properties"
create_queue_with_dlq "auctra-c1-bankeauction-properties"
create_queue_with_dlq "auctra-bankauctions-properties"

# 4. SES Verified Email Identities
echo "[SES] Verifying sender email identities..."
aws ses verify-email-identity --email-address "noreply@transactional.auctra.com" --endpoint-url "$ENDPOINT" --region "$REGION" >/dev/null || true
aws ses verify-email-identity --email-address "alerts@alerts.auctra.com" --endpoint-url "$ENDPOINT" --region "$REGION" >/dev/null || true
aws ses verify-email-identity --email-address "hello@marketing.auctra.com" --endpoint-url "$ENDPOINT" --region "$REGION" >/dev/null || true

echo "[LocalStack Setup] All resources created successfully!"
aws sqs list-queues --endpoint-url "$ENDPOINT" --region "$REGION"
aws ses list-identities --endpoint-url "$ENDPOINT" --region "$REGION"

