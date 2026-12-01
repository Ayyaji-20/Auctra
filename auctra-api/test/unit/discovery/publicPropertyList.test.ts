import { Prisma } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import { AppError } from '../../../src/http/errors'
import { mapSearchError } from '../../../src/modules/discovery/publicPropertyList.service'

function rawQueryError(postgresCode: string) {
  return new Prisma.PrismaClientKnownRequestError('raw query failed', {
    code: 'P2010',
    clientVersion: 'test',
    meta: { code: postgresCode, message: 'ERROR: ...' }
  })
}

describe('mapSearchError', () => {
  it('turns a statement timeout into a retryable 503', () => {
    const mapped = mapSearchError(rawQueryError('57014'), false)
    expect(mapped).toBeInstanceOf(AppError)
    expect(mapped).toMatchObject({
      statusCode: 503,
      code: 'SEARCH_UNAVAILABLE',
      retryable: true
    })
  })

  it('turns bad data from a cursor into 400 INVALID_CURSOR', () => {
    expect(mapSearchError(rawQueryError('22007'), true)).toMatchObject({
      statusCode: 400,
      code: 'INVALID_CURSOR'
    })
  })

  it('leaves bad data without a cursor and other errors unchanged', () => {
    const badData = rawQueryError('22007')
    expect(mapSearchError(badData, false)).toBe(badData)
    const other = new Error('connection lost')
    expect(mapSearchError(other, true)).toBe(other)
  })
})
