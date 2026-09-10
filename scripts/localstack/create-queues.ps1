# Create BaankNet SQS queues on LocalStack Desktop (or any SQS at AWS_ENDPOINT_URL).
# Usage (PowerShell, from repo root):
#   .\scripts\localstack\create-queues.ps1
#
# Optional env overrides:
#   $env:AWS_ENDPOINT_URL = "http://localhost:4566"
#   $env:AWS_REGION = "ap-south-1"
#   $env:BAANK_NET_SQS_QUEUE_NAME = "auctra-baanknet-properties"  # optional; matches BaankNetConfig default

$ErrorActionPreference = "Stop"

function Get-AwsCliFileUri {
    param([Parameter(Mandatory = $true)][string]$Path)
    $normalized = (Resolve-Path -LiteralPath $Path).Path -replace "\\", "/"
    if ($normalized -match "^([A-Za-z]):") {
        $drive = $Matches[1].ToLower()
        return "file://${drive}:$($normalized.Substring(2))"
    }
    return "file://$normalized"
}

function Invoke-AwsCli {
    param(
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [Parameter(Mandatory = $true)][string]$FailureMessage
    )
    & aws @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw $FailureMessage
    }
}

$Endpoint = if ($env:AWS_ENDPOINT_URL) { $env:AWS_ENDPOINT_URL } else { "http://localhost:4566" }
$Region = if ($env:AWS_REGION) { $env:AWS_REGION } else { "ap-south-1" }
$QueueName = if ($env:BAANK_NET_SQS_QUEUE_NAME) {
    $env:BAANK_NET_SQS_QUEUE_NAME
} elseif ($env:SQS_QUEUE_NAME) {
    Write-Warning "SQS_QUEUE_NAME is deprecated; use BAANK_NET_SQS_QUEUE_NAME."
    $env:SQS_QUEUE_NAME
} else {
    "auctra-baanknet-properties"
}
$DlqName = "$QueueName-dlq"

Write-Host "Creating SQS queues on $Endpoint (region=$Region)..."

Invoke-AwsCli -Arguments @(
    "sqs", "create-queue",
    "--queue-name", $DlqName,
    "--endpoint-url", $Endpoint,
    "--region", $Region
) -FailureMessage "Failed to create DLQ '$DlqName'."

$DlqUrl = aws sqs get-queue-url `
    --queue-name $DlqName `
    --endpoint-url $Endpoint `
    --region $Region `
    --output text
if ($LASTEXITCODE -ne 0) {
    throw "Failed to resolve DLQ URL for '$DlqName'."
}

$DlqArn = aws sqs get-queue-attributes `
    --queue-url $DlqUrl `
    --attribute-names QueueArn `
    --endpoint-url $Endpoint `
    --region $Region `
    --query "Attributes.QueueArn" `
    --output text
if ($LASTEXITCODE -ne 0) {
    throw "Failed to read DLQ ARN for '$DlqName'."
}

# AWS CLI on Windows mangles inline --attributes JSON; cli-input-json is reliable.
$InputJson = @{
    QueueName  = $QueueName
    Attributes = @{
        VisibilityTimeout = "120"
        RedrivePolicy     = "{`"deadLetterTargetArn`":`"$DlqArn`",`"maxReceiveCount`":`"5`"}"
    }
} | ConvertTo-Json -Depth 4 -Compress

$InputFile = Join-Path $env:TEMP "localstack-create-$QueueName.json"
try {
    [System.IO.File]::WriteAllText($InputFile, $InputJson)
    $InputFileUri = Get-AwsCliFileUri -Path $InputFile

    Invoke-AwsCli -Arguments @(
        "sqs", "create-queue",
        "--cli-input-json", $InputFileUri,
        "--endpoint-url", $Endpoint,
        "--region", $Region
    ) -FailureMessage "Failed to create main queue '$QueueName'."
}
finally {
    if (Test-Path -LiteralPath $InputFile) {
        Remove-Item -Force -LiteralPath $InputFile
    }
}

Write-Host "Created:"
Write-Host "  - $DlqName"
Write-Host "  - $QueueName (with DLQ redrive)"
