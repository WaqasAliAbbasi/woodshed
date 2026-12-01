// Server-wide headers, and the same-origin check on writes. Signing in is warden's (warden.ts).
import type { RequestHandler } from 'express'

// Script only from this origin: the built bundle has no eval (its two `Function(` calls are unreachable fallbacks in
// bundled polyfills). Styles inline too, since OSMD and React set them; fonts from Google Fonts (src/index.css).
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ')

export const securityHeaders: RequestHandler = (_req, res, next) => {
  // Traefik adds HSTS, nosniff and frame denial for every app; these are this app's own, and hold without it.
  res.set({ 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin' })
  next()
}

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS'])

/** Writes must come from this origin's own pages (Origin, or Sec-Fetch-Site when a browser leaves Origin out). The
 * sign-in cookies are SameSite=Lax, which every *.waqasali.dev site counts as the same site, so Lax alone would let
 * any of them post here. */
export function sameOrigin(publicUrl: URL): RequestHandler {
  return (req, res, next) => {
    if (SAFE.has(req.method)) return next()
    const origin = req.get('origin')
    const ok = origin ? origin === publicUrl.origin : req.get('sec-fetch-site') === 'same-origin'
    if (ok) return next()
    res.status(403).json({ error: 'Cross-site request refused' })
  }
}
