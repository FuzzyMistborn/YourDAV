import type { FastifyReply, FastifyRequest } from 'fastify'

/**
 * No route takes a list, but `?a=1&a=2` parses into one: refuse it here rather
 * than have every handler guard against a query param that isn't a string.
 */
export async function queryCheck(req: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (Object.values(req.query ?? {}).some(Array.isArray)) {
    await reply.code(400).send({ error: 'bad_request', message: 'Repeated query parameters are not supported' })
  }
}
