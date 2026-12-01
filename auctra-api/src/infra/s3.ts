import {
  CreateBucketCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import type { Logger } from 'pino'
import { env } from '../config/env'

let sharedS3Client: S3Client | null = null
let sharedS3PublicSigningClient: S3Client | null = null

function createS3Client(endpoint: string | undefined): S3Client {
  return new S3Client({
    region: env.S3_REGION,
    ...(endpoint ? { endpoint } : {}),
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    ...(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY
      ? {
          credentials: {
            accessKeyId: env.AWS_ACCESS_KEY_ID,
            secretAccessKey: env.AWS_SECRET_ACCESS_KEY
          }
        }
      : {})
  })
}

/** Internal S3 access from the API process (Docker service DNS or AWS endpoint). */
export function getS3Client(): S3Client {
  if (!sharedS3Client) {
    sharedS3Client = createS3Client(env.S3_ENDPOINT)
  }
  return sharedS3Client
}

/** Presigned URLs must use a host reachable by scrapers (often differs from S3_ENDPOINT in Docker). */
function getS3PublicSigningClient(): S3Client {
  if (!sharedS3PublicSigningClient) {
    sharedS3PublicSigningClient = createS3Client(env.S3_PUBLIC_ENDPOINT)
  }
  return sharedS3PublicSigningClient
}

export function closeS3Clients(): void {
  sharedS3Client?.destroy()
  sharedS3PublicSigningClient?.destroy()
  sharedS3Client = null
  sharedS3PublicSigningClient = null
}

export async function ensureS3BucketExists(log?: Logger): Promise<void> {
  if (env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test') {
    return
  }
  const client = getS3Client()
  try {
    await client.send(new HeadBucketCommand({ Bucket: env.S3_BUCKET }))
  } catch {
    await client.send(new CreateBucketCommand({ Bucket: env.S3_BUCKET }))
    log?.info({ bucket: env.S3_BUCKET }, 'created S3 bucket')
  }
}

export async function headObjectByteSize(
  bucket: string,
  key: string
): Promise<number | null> {
  const client = getS3Client()
  try {
    const response = await client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: key })
    )
    return response.ContentLength ?? null
  } catch {
    return null
  }
}

export async function createPresignedPutUrl(input: {
  bucket: string
  key: string
  mimeType: string
  expiresInSec: number
}): Promise<string> {
  const client = getS3PublicSigningClient()
  const command = new PutObjectCommand({
    Bucket: input.bucket,
    Key: input.key,
    ContentType: input.mimeType
  })
  return getSignedUrl(client, command, { expiresIn: input.expiresInSec })
}

/** For read views: a missing download link must not fail the whole response. */
export async function presignGetUrlOrNull(input: {
  bucket: string
  key: string
}): Promise<string | null> {
  try {
    return await createPresignedGetUrl(input)
  } catch {
    return null
  }
}

export async function createPresignedGetUrl(input: {
  bucket: string
  key: string
  expiresInSec?: number
}): Promise<string> {
  const command = new GetObjectCommand({
    Bucket: input.bucket,
    Key: input.key
  })
  return getSignedUrl(getS3PublicSigningClient(), command, {
    expiresIn: input.expiresInSec ?? env.PUBLIC_ASSET_URL_TTL_SEC
  })
}
