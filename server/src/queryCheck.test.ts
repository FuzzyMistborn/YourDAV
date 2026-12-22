import Fastify from 'fastify'
import { describe, expect, it } from 'vitest'
import { queryCheck } from './queryCheck.js'

describe('queryCheck', () => {
  it('400s a repeated query parameter and lets single ones through', async () => {
    const app = Fastify()
    app.addHook('preValidation', queryCheck)
    app.get('/', async () => 'ok')
    expect((await app.inject('/?a=1&b=2')).statusCode).toBe(200)
    expect((await app.inject('/?a=1&a=2')).statusCode).toBe(400)
  })
})
