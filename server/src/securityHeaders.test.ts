import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { inlineScriptHashes, securityHeaders } from './securityHeaders.js'

async function get(url: string, frameAncestors = "'none'") {
  const app = Fastify()
  app.addHook('onSend', securityHeaders(inlineScriptHashes('<script>a()</script>'), frameAncestors))
  app.get('/api/x', async () => ({}))
  app.get('/api/photo', async (_req, reply) => reply.header('Cache-Control', 'private, max-age=300').send('x'))
  app.get('/page', async () => 'x')
  return (await app.inject(url)).headers
}

describe('securityHeaders', () => {
  it('allows the inline script by hash and refuses framing by default', async () => {
    const headers = await get('/page')
    expect(headers['content-security-policy']).toMatch(/script-src 'self' 'sha256-[A-Za-z0-9+/]+=*'/)
    expect(headers['content-security-policy']).toContain("frame-ancestors 'none'")
    expect(headers['x-frame-options']).toBe('DENY')
    expect(headers['x-content-type-options']).toBe('nosniff')
    expect(headers['cache-control']).toBeUndefined()
  })

  it('honours a configured frame-ancestors', async () => {
    const headers = await get('/page', "'self' https://ha.example.com")
    expect(headers['content-security-policy']).toContain("frame-ancestors 'self' https://ha.example.com")
    expect(headers['x-frame-options']).toBeUndefined()
  })

  it('marks API responses uncacheable unless the route chose otherwise', async () => {
    expect((await get('/api/x'))['cache-control']).toBe('no-store')
    expect((await get('/api/photo'))['cache-control']).toBe('private, max-age=300')
  })
})
