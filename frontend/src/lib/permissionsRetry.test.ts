import { describe, expect, it } from 'vitest'
import { permissionsRetryDelayMs } from './permissionsRetry'

describe('permissionsRetryDelayMs', () => {
  it('starts at 2 s and grows to a 10 s ceiling', () => {
    expect([0, 1, 2, 3, 4].map(permissionsRetryDelayMs)).toEqual([2000, 3000, 5000, 8000, 10000])
    expect(permissionsRetryDelayMs(50)).toBe(10000)
  })

  it('treats a negative or invalid attempt as the first retry', () => {
    expect(permissionsRetryDelayMs(-3)).toBe(2000)
    expect(permissionsRetryDelayMs(Number.NaN)).toBe(2000)
  })
})
