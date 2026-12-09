import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetConnectionMonitorForTests,
  dismissConnectionNotice,
  getConnectionState,
  probeDelayMs,
  reportGiveUp,
  subscribeConnection,
} from './connectionMonitor'

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('connection monitor', () => {
  it('a give-up while the server answers the probe is a one-off: nothing is shown', async () => {
    __resetConnectionMonitorForTests(async () => true)
    reportGiveUp()
    await vi.advanceTimersByTimeAsync(0)
    expect(getConnectionState()).toBe('ok')
  })

  it('a give-up while the probe fails: lost, then restored once the server answers', async () => {
    let up = false
    __resetConnectionMonitorForTests(async () => up)
    const seen: string[] = []
    subscribeConnection(() => seen.push(getConnectionState()))
    reportGiveUp()
    await vi.advanceTimersByTimeAsync(0)
    expect(getConnectionState()).toBe('lost')
    await vi.advanceTimersByTimeAsync(6000) // two failed probes
    expect(getConnectionState()).toBe('lost')
    up = true
    await vi.advanceTimersByTimeAsync(3000)
    expect(getConnectionState()).toBe('restored')
    expect(seen).toEqual(['lost', 'restored'])
  })

  it('many give-ups at once start ONE probe loop', async () => {
    const probe = vi.fn(async () => false)
    __resetConnectionMonitorForTests(probe)
    for (let i = 0; i < 25; i += 1) reportGiveUp()
    await vi.advanceTimersByTimeAsync(0)
    expect(probe).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3000)
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('dismissing the "connection is back" notice returns to ok; dismissing while lost does nothing', async () => {
    let up = false
    __resetConnectionMonitorForTests(async () => up)
    reportGiveUp()
    await vi.advanceTimersByTimeAsync(0)
    dismissConnectionNotice()
    expect(getConnectionState()).toBe('lost')
    up = true
    await vi.advanceTimersByTimeAsync(3000)
    expect(getConnectionState()).toBe('restored')
    dismissConnectionNotice()
    expect(getConnectionState()).toBe('ok')
  })

  it('a probe that never answers is slowed down after a minute (3 s, then 10 s)', () => {
    expect([0, 19].map(probeDelayMs)).toEqual([3000, 3000])
    expect([20, 50].map(probeDelayMs)).toEqual([10000, 10000])
    expect(probeDelayMs(Number.NaN)).toBe(3000)
  })
})
