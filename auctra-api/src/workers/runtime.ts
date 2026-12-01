import { env } from '../config/env'
import { closeInfra, createInfra, type Infra } from '../infra'
import { createStdoutLogger } from '../infra/logger'

export type WorkerHandle = {
  /** Stops taking new work and resolves once in-flight work is done. */
  stop(): Promise<void>
}

/**
 * Process host for every background worker: builds the infra once, starts the worker,
 * and on SIGINT/SIGTERM stops it, waits for in-flight work (bounded by
 * SHUTDOWN_TIMEOUT_MS) and closes every client before exiting.
 */
export function runWorker(
  name: string,
  start: (infra: Infra) => Promise<WorkerHandle>
): void {
  const log = createStdoutLogger(name)

  void (async () => {
    const infra = await createInfra(log)
    const handle = await start(infra)
    log.info('worker started')

    let stopping = false
    const stop = async (reason: string, exitCode: number) => {
      if (stopping) {
        return
      }
      stopping = true
      log.info({ reason }, 'worker stopping')
      const forceExit = setTimeout(() => {
        log.error('worker shutdown timed out; exiting')
        process.exit(1)
      }, env.SHUTDOWN_TIMEOUT_MS).unref()
      await handle.stop().catch((error: unknown) => {
        log.error({ err: error }, 'worker stop failed')
        exitCode = 1
      })
      await closeInfra(infra)
      clearTimeout(forceExit)
      log.info('worker stopped')
      process.exit(exitCode)
    }

    process.once('SIGINT', () => void stop('SIGINT', 0))
    process.once('SIGTERM', () => void stop('SIGTERM', 0))
    process.on('unhandledRejection', (reason) => {
      log.error({ err: reason }, 'unhandled promise rejection')
    })
    process.on('uncaughtException', (error) => {
      log.fatal({ err: error }, 'uncaught exception')
      void stop('uncaughtException', 1)
    })
  })().catch((error: unknown) => {
    log.fatal({ err: error }, 'worker failed to start')
    process.exit(1)
  })
}

/**
 * Runs `task` every `intervalMs`, never overlapping itself. The first run starts
 * immediately; stop() waits for a run in progress.
 */
export function runEvery(
  intervalMs: number,
  task: () => Promise<void>,
  onError: (error: unknown) => void
): WorkerHandle {
  let running: Promise<void> | null = null
  const tick = () => {
    if (running) {
      return
    }
    running = task()
      .catch(onError)
      .finally(() => {
        running = null
      })
  }
  const timer = setInterval(tick, intervalMs)
  tick()
  return {
    stop: async () => {
      clearInterval(timer)
      await running
    }
  }
}
