import { createHash } from 'node:crypto'
import type { FastifyReply, FastifyRequest, onSendHookHandler } from 'fastify'

/** CSP hashes for the inline scripts in the built page (the pre-paint theme script). */
export function inlineScriptHashes(html: string): string[] {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    (m) => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`,
  )
}

export function securityHeaders(scriptHashes: string[], frameAncestors: string): onSendHookHandler {
  const csp = [
    "default-src 'self'",
    ["script-src 'self'", ...scriptHashes].join(' '),
    // Vue style bindings and FullCalendar's positioning are style attributes.
    "style-src 'self' 'unsafe-inline'",
    // data:/blob: are the contact photo preview and resize.
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestors}`,
  ].join('; ')

  return async function (req: FastifyRequest, reply: FastifyReply, payload: unknown) {
    reply.header('Content-Security-Policy', csp)
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Referrer-Policy', 'same-origin')
    // The older header can't name other origins, so only send it when nobody may frame the app.
    if (frameAncestors === "'none'") reply.header('X-Frame-Options', 'DENY')
    // API responses are one user's data; routes that want caching (photos) say so themselves.
    if (req.url.startsWith('/api') && !reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store')
    return payload
  }
}
