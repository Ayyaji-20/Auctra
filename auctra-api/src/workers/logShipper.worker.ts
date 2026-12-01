import { createReadStream } from 'node:fs'
import { readdir, stat, unlink, writeFile, access } from 'node:fs/promises'
import { join } from 'node:path'
import { PutObjectCommand } from '@aws-sdk/client-s3'
import type { Logger } from 'pino'
import { env } from '../config/env'
import { ensureS3BucketExists, getS3Client } from '../infra/s3'
import { runEvery, runWorker } from './runtime'

const DAY_MS = 24 * 60 * 60 * 1000

/** Today's file is still being written by the API's rotating logger. */
function isActiveLogFile(name: string, today: string): boolean {
  return name.includes(`.${today}.`) || name === 'app.log'
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false
  )
}

async function uploadFile(path: string, key: string): Promise<void> {
  const { size } = await stat(path)
  const body = createReadStream(path)
  try {
    await getS3Client().send(
      new PutObjectCommand({
        Bucket: env.S3_BUCKET,
        Key: key,
        Body: body,
        ContentLength: size
      })
    )
  } finally {
    body.destroy()
  }
}

/** Uploads finished daily log files once (marked with `.shipped`), then prunes old files. */
async function shipRotatedLogs(log: Logger): Promise<void> {
  const logDir = join(process.cwd(), env.LOG_DIR)
  if (!(await exists(logDir))) {
    return
  }
  const today = new Date().toISOString().slice(0, 10)
  await ensureS3BucketExists(log)

  for (const name of await readdir(logDir)) {
    const path = join(logDir, name)
    if (
      !name.endsWith('.log') ||
      isActiveLogFile(name, today) ||
      (await exists(`${path}.shipped`))
    ) {
      continue
    }
    const key = `${env.LOGS_S3_PREFIX}/${name}`
    await uploadFile(path, key)
    await writeFile(`${path}.shipped`, new Date().toISOString())
    log.info({ file: name, key }, 'uploaded rotated log')
  }

  const cutoff = Date.now() - env.LOG_RETENTION_DAYS * DAY_MS
  for (const name of await readdir(logDir)) {
    const path = join(logDir, name)
    const shippedLog =
      name.endsWith('.log') && (await exists(`${path}.shipped`))
    if (!shippedLog && !name.endsWith('.shipped')) {
      continue
    }
    if ((await stat(path)).mtimeMs < cutoff) {
      await unlink(path)
      log.info({ file: name }, 'deleted expired log file')
    }
  }
}

runWorker('log-shipper-worker', async (infra) =>
  runEvery(
    env.LOG_SHIP_INTERVAL_MS,
    () => shipRotatedLogs(infra.log),
    (error) => infra.log.error({ err: error }, 'log shipping failed')
  )
)
