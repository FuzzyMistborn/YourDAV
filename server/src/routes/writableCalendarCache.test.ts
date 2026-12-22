import type { Calendar } from '@yourdav/shared'
import { describe, expect, it, vi } from 'vitest'
import { createWritableCalendarCache, WRITABLE_CACHE_TTL_MS } from './writableCalendarCache.js'

const dav = { baseUrl: 'https://dav.example', username: 'u', password: 'p' }
const calendar = (id: string, readOnly = false) => ({ id, readOnly }) as Calendar

function setup(calendars: Calendar[]) {
  let time = 0
  const discover = vi.fn(async () => calendars)
  return { cache: createWritableCalendarCache(() => time), discover, advance: (ms: number) => (time += ms) }
}

describe('writable calendar cache', () => {
  it('reuses a writable answer until it expires', async () => {
    const { cache, discover, advance } = setup([calendar('a')])
    await cache.find(dav, 'a', discover)
    await cache.find(dav, 'a', discover)
    expect(discover).toHaveBeenCalledTimes(1)
    advance(WRITABLE_CACHE_TTL_MS)
    await cache.find(dav, 'a', discover)
    expect(discover).toHaveBeenCalledTimes(2)
  })

  it('always rediscovers read-only and unknown calendars', async () => {
    const { cache, discover } = setup([calendar('ro', true)])
    expect((await cache.find(dav, 'ro', discover))?.readOnly).toBe(true)
    await cache.find(dav, 'ro', discover)
    expect(await cache.find(dav, 'missing', discover)).toBeUndefined()
    expect(discover).toHaveBeenCalledTimes(3)
  })

  it('does not share answers across credentials, and forgets on request', async () => {
    const { cache, discover } = setup([calendar('a')])
    await cache.find(dav, 'a', discover)
    await cache.find({ ...dav, password: 'other' }, 'a', discover)
    cache.forget(dav)
    await cache.find(dav, 'a', discover)
    expect(discover).toHaveBeenCalledTimes(3)
  })
})
