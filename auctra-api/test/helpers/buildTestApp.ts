import pino from 'pino'
import type { Logger } from 'pino'
import { buildApp } from '../../src/app'
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RateLimitError,
  UnauthorizedError
} from '../../src/http/errors'
import { ensureTestDatabase } from './testDatabase'

type BuildTestAppOptions = {
  errorProbes?: boolean
  logger?: Logger
}

export async function buildTestApp(options: BuildTestAppOptions = {}) {
  await ensureTestDatabase()
  const logger = options.logger ?? pino({ level: 'silent' })
  const app = await buildApp({ logger })

  // Extra routes so error handler tests can throw without changing real endpoints.
  if (options.errorProbes) {
    app.get('/__test__/app-error', async () => {
      throw new NotFoundError('User not found', 'USER_NOT_FOUND')
    })

    app.post(
      '/__test__/validate',
      {
        schema: {
          body: {
            type: 'object',
            required: ['name'],
            properties: {
              name: { type: 'string' }
            }
          }
        }
      },
      async () => ({ ok: true })
    )

    app.get('/__test__/boom', async () => {
      throw new Error('secret boom')
    })

    app.get('/__test__/unauthorized', async () => {
      throw new UnauthorizedError()
    })

    app.get('/__test__/forbidden', async () => {
      throw new ForbiddenError()
    })

    app.get('/__test__/rate-limit', async () => {
      throw new RateLimitError()
    })

    app.get('/__test__/too-large', async () => {
      const error = new Error('Request body is too large') as Error & {
        statusCode: number
      }
      error.statusCode = 413
      throw error
    })

    app.get('/__test__/app-error-mentions-prisma', async () => {
      throw new ConflictError(
        'Prisma unique constraint hit: email taken',
        'EMAIL_TAKEN'
      )
    })

    app.get('/__test__/prisma', async () => {
      const error = new Error(
        'Invalid `prisma.user.create()` invocation in /app/src/modules/users/user.service.ts:58'
      )
      error.name = 'PrismaClientKnownRequestError'
      throw error
    })
  }

  return app
}

export type TestApp = Awaited<ReturnType<typeof buildTestApp>>
