import { env } from './config/env'
import { createAppLogger } from './infra/logger'
import { buildApp } from './app'

async function main(): Promise<void> {
  const { logger, close: closeLogger } = await createAppLogger()
  const app = await buildApp({ logger })

  let stopping = false
  const stop = async (reason: string, exitCode: number) => {
    if (stopping) {
      return
    }
    stopping = true
    logger.info({ reason }, 'shutting down')
    const forceExit = setTimeout(() => {
      logger.error('shutdown timed out; exiting')
      process.exit(1)
    }, env.SHUTDOWN_TIMEOUT_MS).unref()
    try {
      await app.close()
    } catch (error) {
      logger.error({ err: error }, 'error while closing the app')
      exitCode = 1
    }
    clearTimeout(forceExit)
    await closeLogger()
    process.exit(exitCode)
  }

  process.once('SIGINT', () => void stop('SIGINT', 0))
  process.once('SIGTERM', () => void stop('SIGTERM', 0))
  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'unhandled promise rejection')
  })
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'uncaught exception')
    void stop('uncaughtException', 1)
  })

  try {
    await app.listen({ port: env.PORT, host: '0.0.0.0' })
  } catch (error) {
    logger.fatal({ err: error }, 'failed to start server')
    await stop('listen failed', 1)
  }
}

void main()
