import { describe, expect, it } from 'vitest'
import { ApiError } from './api'
import { isTransientLoadError, sessionRetryDelayMs } from './sessionRetry'

describe('isTransientLoadError', () => {
  it('a gateway answer, a rate limit and a dropped connection are transient', () => {
    for (const code of [429, 502, 503, 504]) expect(isTransientLoadError(new ApiError('x', code))).toBe(true)
    expect(isTransientLoadError(new TypeError('Failed to fetch'))).toBe(true)
  })

  it('a real 401 or an answer from the application itself is not transient', () => {
    for (const code of [400, 401, 403, 404, 500]) expect(isTransientLoadError(new ApiError('x', code))).toBe(false)
    expect(isTransientLoadError(new Error('boom'))).toBe(false)
    expect(isTransientLoadError(null)).toBe(false)
  })
})

describe('sessionRetryDelayMs', () => {
  it('steps 2, 3, 5, 8, 10 s and stays at 10 s', () => {
    expect([0, 1, 2, 3, 4, 5, 20].map(sessionRetryDelayMs)).toEqual([2000, 3000, 5000, 8000, 10000, 10000, 10000])
  })

  it('an invalid or negative attempt starts at 2 s', () => {
    for (const a of [-1, Number.NaN, Number.POSITIVE_INFINITY]) expect(sessionRetryDelayMs(a)).toBe(2000)
  })
})
