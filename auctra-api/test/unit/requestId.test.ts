import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { generateRequestId } from '../../src/http/requestId'

function fakeReq(value?: string) {
  return {
    headers: value === undefined ? {} : { 'x-request-id': value }
  } as Parameters<typeof generateRequestId>[0]
}

describe('generateRequestId', () => {
  it('accepts a UUID from x-request-id', () => {
    const requestId = randomUUID()
    expect(generateRequestId(fakeReq(requestId))).toBe(requestId)
  })

  it('mints a UUID when the header is missing or unsafe', () => {
    expect(generateRequestId(fakeReq())).toMatch(/^[0-9a-f-]{36}$/i)
    expect(generateRequestId(fakeReq('nope'))).not.toBe('nope')
    expect(generateRequestId(fakeReq('../src/app.ts'))).not.toBe(
      '../src/app.ts'
    )
  })
})
