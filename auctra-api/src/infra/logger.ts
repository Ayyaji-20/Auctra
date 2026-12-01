import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import pino, { type Logger, multistream } from 'pino'
import buildRoll from 'pino-roll'
import { Client } from '@elastic/elasticsearch'
import { env } from '../config/env'
import { ensureLogIndex, logIndexName } from './logIndex'

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.Authorization',
  'req.headers.cookie',
  'req.headers.Cookie',
  'req.headers["x-cron-secret"]',
  'password',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  '*.password',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.secret',
  'req.body.password',
  'req.body.token'
]

const ES_BATCH_SIZE = 500
const ES_FLUSH_INTERVAL_MS = 2_000
/** Lines kept while Elasticsearch is slow or down; older lines are dropped beyond this. */
const ES_MAX_BUFFERED = 5_000

/**
 * Indexes log lines into Elasticsearch in bulk batches. Bounded: when Elasticsearch
 * cannot keep up, the oldest buffered lines are dropped instead of growing memory.
 * Shipping failures never affect requests.
 */
class ElasticsearchLogStream extends Writable {
  private readonly client = new Client({ node: env.ELASTICSEARCH_URL })
  private readonly index = logIndexName()
  private buffer: object[] = []
  private dropped = 0
  private flushing: Promise<void> | null = null
  private indexReady = false
  private readonly timer = setInterval(
    () => void this.flush(),
    ES_FLUSH_INTERVAL_MS
  ).unref()

  override _write(
    chunk: Buffer | string,
    _encoding: BufferEncoding,
    callback: () => void
  ): void {
    const document = toLogDocument(chunk.toString())
    if (document) {
      this.buffer.push(document)
      if (this.buffer.length > ES_MAX_BUFFERED) {
        this.buffer.shift()
        this.dropped += 1
      }
      if (this.buffer.length >= ES_BATCH_SIZE) {
        void this.flush()
      }
    }
    callback()
  }

  override _final(callback: () => void): void {
    clearInterval(this.timer)
    void this.flush()
      .then(() => this.client.close())
      .finally(callback)
  }

  private flush(): Promise<void> {
    this.flushing ??= this.drain().finally(() => {
      this.flushing = null
    })
    return this.flushing
  }

  /** Sends batches until the buffer is empty; stops early if Elasticsearch fails. */
  private async drain(): Promise<void> {
    while (this.buffer.length > 0) {
      const batch = this.buffer.splice(0, ES_BATCH_SIZE)
      try {
        await this.send(batch)
      } catch (error) {
        process.stderr.write(
          `[logs] elasticsearch bulk failed: ${String(error)}\n`
        )
        return
      }
    }
  }

  private async send(batch: object[]): Promise<void> {
    if (!this.indexReady) {
      await ensureLogIndex(this.client)
      this.indexReady = true
    }
    if (this.dropped > 0) {
      process.stderr.write(`[logs] dropped ${this.dropped} log lines\n`)
      this.dropped = 0
    }
    const response = await this.client.bulk({
      index: this.index,
      refresh: false,
      operations: batch.flatMap((document) => [{ index: {} }, document])
    })
    if (response.errors) {
      const failed = response.items.filter((item) => item.index?.error)
      process.stderr.write(
        `[logs] elasticsearch rejected ${failed.length} log lines: ${JSON.stringify(failed[0]?.index?.error)}\n`
      )
    }
  }
}

function toLogDocument(line: string): object | null {
  try {
    const { time, level, msg, err, ...rest } = JSON.parse(line) as Record<
      string,
      unknown
    >
    return {
      '@timestamp':
        typeof time === 'string' || typeof time === 'number'
          ? new Date(time).toISOString()
          : new Date().toISOString(),
      level,
      message: msg,
      environment: env.NODE_ENV,
      ...rest,
      ...(err === undefined
        ? {}
        : { err: typeof err === 'object' ? err : { message: String(err) } })
    }
  } catch {
    return null
  }
}

function loggerOptions(service: string): pino.LoggerOptions {
  return {
    level: env.LOG_LEVEL,
    base: { service },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    formatters: {
      level: (_label, number) => ({ level: number })
    }
  }
}

export type AppLogger = {
  logger: Logger
  /** Flushes buffered lines and closes file and Elasticsearch streams. */
  close(): Promise<void>
}

export async function createAppLogger(
  service = 'auctra-api'
): Promise<AppLogger> {
  const logDir = join(process.cwd(), env.LOG_DIR)
  mkdirSync(logDir, { recursive: true })

  const fileStream = await buildRoll({
    file: join(logDir, 'app'),
    frequency: 'daily',
    mkdir: true,
    extension: '.log',
    dateFormat: 'yyyy-MM-dd',
    limit: { count: env.LOG_RETENTION_DAYS }
  })
  const owned: NodeJS.WritableStream[] = [fileStream]
  if (env.LOG_TO_ELASTICSEARCH) {
    owned.push(new ElasticsearchLogStream())
  }

  const logger = pino(
    loggerOptions(service),
    multistream([
      { stream: process.stdout },
      ...owned.map((stream) => ({ stream }))
    ])
  )

  return {
    logger,
    close: async () => {
      logger.flush()
      await Promise.all(
        owned.map(
          (stream) =>
            new Promise<void>((resolve) => {
              stream.once('finish', () => resolve())
              stream.once('error', () => resolve())
              stream.end()
            })
        )
      )
    }
  }
}

/** For worker processes: stdout only, so containers never share log files. */
export function createStdoutLogger(service: string): Logger {
  return pino(loggerOptions(service))
}
