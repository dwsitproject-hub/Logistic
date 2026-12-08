import { describe, expect, it } from 'vitest'
import { getRetryDelayMs, isIdempotentMethod, isTransientError } from './apiRetry'

describe('getRetryDelayMs', () => {
  it('pauses 1 s, 2 s, 4 s and then stops', () => {
    expect([0, 1, 2].map(getRetryDelayMs)).toEqual([1000, 2000, 4000])
    expect(getRetryDelayMs(3)).toBeNull()
    expect(getRetryDelayMs(10)).toBeNull()
  })

  it('treats an invalid attempt as the first retry', () => {
    expect(getRetryDelayMs(-1)).toBe(1000)
    expect(getRetryDelayMs(Number.NaN)).toBe(1000)
  })
})

describe('isIdempotentMethod', () => {
  it('allows GET and HEAD only, whatever the case', () => {
    expect(isIdempotentMethod('get')).toBe(true)
    expect(isIdempotentMethod('GET')).toBe(true)
    expect(isIdempotentMethod('head')).toBe(true)
    expect(isIdempotentMethod(undefined)).toBe(true)
    for (const m of ['post', 'put', 'patch', 'delete', 'POST']) expect(isIdempotentMethod(m)).toBe(false)
  })
})

describe('what counts as transient', () => {
  it('retries a gateway answer and a dropped connection, nothing else', () => {
    expect(isTransientError({ response: { status: 502 } })).toBe(true)
    expect(isTransientError({ response: { status: 503 } })).toBe(true)
    expect(isTransientError({ response: { status: 504 } })).toBe(true)
    expect(isTransientError({ code: 'ERR_NETWORK', message: 'Network Error' })).toBe(true)
    // a real answer from the application is never repeated
    for (const status of [400, 401, 403, 404, 500]) expect(isTransientError({ response: { status } })).toBe(false)
    // a cancelled request is not a failure to retry
    expect(isTransientError({ code: 'ERR_CANCELED', message: 'canceled' })).toBe(false)
  })
})
