import { describe, expect, it } from 'vitest'
import { GET, HEAD } from './route'

describe('GET and HEAD /health (load balancer check)', () => {
  it('HEAD answers 200 with no body, never cached', async () => {
    const res = HEAD()
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('GET answers 200 OK as plain text', async () => {
    const res = GET()
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('OK')
    expect(res.headers.get('content-type')).toContain('text/plain')
  })
})
