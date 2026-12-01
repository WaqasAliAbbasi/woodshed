// warden (https://github.com/WaqasAliAbbasi/warden) is the only sign-in, for Claude and for the web app alike. Both get
// the same kind of token: a short-lived EdDSA JWT for this app, checked offline against warden's published key. No
// passwords, sessions or OAuth state live here.
//
// - Claude: /mcp is a resource server; protectedResourceRouter points Claude at warden, wardenVerifier checks the token.
// - The web app: this origin is a built-in warden client. /auth/login sends the browser to warden (passkey), the
//   callback swaps the code for tokens, and both tokens live in HttpOnly cookies. requireUser checks the access token
//   on each request and quietly refreshes it when it expires.
import { createHash, randomBytes } from 'node:crypto'
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js'
import type { OAuthTokenVerifier } from '@modelcontextprotocol/sdk/server/auth/provider.js'
import express, { type Request, type RequestHandler, type Response, type Router } from 'express'
import { type JWTVerifyGetKey, createRemoteJWKSet, errors, jwtVerify } from 'jose'

export interface Warden {
  /** warden's origin, compared to `iss` exactly. */
  issuer: string
  /** This app's MCP URL, as warden's RESOURCES lists it: every token for this app carries it as `aud`. */
  resource: string
}

export function wardenVerifier({ issuer, resource }: Warden, keys: JWTVerifyGetKey = createRemoteJWKSet(new URL('/jwks.json', issuer))): OAuthTokenVerifier {
  return {
    async verifyAccessToken(token) {
      try {
        const { payload } = await jwtVerify(token, keys, { issuer, audience: resource, algorithms: ['EdDSA'], typ: 'at+jwt', requiredClaims: ['sub', 'exp'] })
        return {
          token,
          clientId: String(payload.client_id),
          scopes: typeof payload.scope === 'string' ? payload.scope.split(' ').filter(Boolean) : [],
          expiresAt: payload.exp,
          resource: new URL(resource),
          extra: { sub: payload.sub },
        }
      } catch (e) {
        // warden unreachable is our problem (500), not a bad token: a 401 would send Claude to re-authorize for nothing.
        if (e instanceof errors.JOSEError && !(e instanceof errors.JWKSTimeout)) throw new InvalidTokenError('Invalid or expired access token')
        throw e
      }
    },
  }
}

/** RFC 9728: tells Claude that warden is where to get a token for `resource`. */
export function protectedResourceRouter({ issuer, resource }: Warden, scopes: string[], name: string): Router {
  const metadata = { resource, authorization_servers: [issuer], scopes_supported: scopes, bearer_methods_supported: ['header'], resource_name: name }
  const path = new URL(resource).pathname
  return express.Router().get(['/.well-known/oauth-protected-resource', `/.well-known/oauth-protected-resource${path}`], (_req, res) => void res.json(metadata))
}

interface Tokens { access_token: string; refresh_token: string }

export interface WebSignIn {
  /** /auth/login, /auth/callback, /auth/logout. */
  router: Router
  /** Lets a signed-in request through (warden's `sub` in res.locals.user); otherwise a browser goes to warden and comes
   * back, an htmx request is told to, and an API call (Accept: application/json) gets a 401. */
  requireUser: RequestHandler
}

const REFRESH_DAYS = 90 // warden's refresh tokens slide: each refresh is good for this long again
const LOGIN_MINUTES = 10

/** Only a plain path on this site, never `//elsewhere`, a full URL or anything a browser might reinterpret. */
export const safeNext = (v: unknown) => (typeof v === 'string' && /^\/(?!\/)[\w/-]*(\?[\w.=&-]*)?$/.test(v) ? v : '/')

export function webSignIn(warden: Warden, scope: string, deps: { keys?: JWTVerifyGetKey; fetch?: typeof fetch } = {}): WebSignIn {
  const verifier = wardenVerifier(warden, deps.keys)
  const fetchFn = deps.fetch ?? fetch
  const origin = new URL(warden.resource).origin
  const callback = `${origin}/auth/callback`
  const secure = origin.startsWith('https:')
  // `__Host-`: Secure, whole site, this host only. Plain names for http://localhost while developing.
  const name = (n: string) => (secure ? `__Host-${n}` : n)
  const ACCESS = name('access'), REFRESH = name('refresh'), LOGIN = name('login')
  const options = { httpOnly: true, secure, sameSite: 'lax' as const, path: '/' }

  const set = (res: Response, tokens: Tokens) => {
    res.cookie(ACCESS, tokens.access_token, { ...options, maxAge: 10 * 60_000 })
    res.cookie(REFRESH, tokens.refresh_token, { ...options, maxAge: REFRESH_DAYS * 86_400_000 })
  }
  const clear = (res: Response) => [ACCESS, REFRESH].forEach((n) => res.clearCookie(n, options))

  async function token(params: Record<string, string>): Promise<Tokens | undefined> {
    const res = await fetchFn(new URL('/token', warden.issuer), { method: 'POST', body: new URLSearchParams({ client_id: origin, resource: warden.resource, ...params }) })
    if (!res.ok) return undefined // refused (expired, revoked, reused): sign in again
    const body = (await res.json()) as Partial<Tokens>
    return body.access_token && body.refresh_token ? (body as Tokens) : undefined
  }

  // A page firing several requests as the access token expires would present one refresh token several times, which
  // warden treats as theft. So each refresh token is redeemed once here and every request holding it shares the result.
  const refreshing = new Map<string, { at: number; tokens: Promise<Tokens | undefined> }>()
  function refreshOnce(refreshToken: string) {
    const now = Date.now()
    for (const [k, v] of refreshing) if (now - v.at > 60_000) refreshing.delete(k)
    const key = createHash('sha256').update(refreshToken).digest('hex')
    let entry = refreshing.get(key)
    if (!entry) {
      // A network failure isn't an answer: don't keep it, so the next request tries again.
      const tokens = token({ grant_type: 'refresh_token', refresh_token: refreshToken }).catch((e) => {
        refreshing.delete(key)
        throw e
      })
      refreshing.set(key, (entry = { at: now, tokens }))
    }
    return entry.tokens
  }

  /** warden's `sub`, if the token is valid and carries the scope. */
  async function user(accessToken: string | undefined): Promise<string | undefined> {
    if (!accessToken) return undefined
    let info: AuthInfo
    try {
      info = await verifier.verifyAccessToken(accessToken)
    } catch (e) {
      if (e instanceof InvalidTokenError) return undefined
      throw e
    }
    return info.scopes.includes(scope) ? String(info.extra?.sub) : undefined
  }

  const requireUser: RequestHandler = async (req, res, next) => {
    try {
      let sub = await user(readCookie(req, ACCESS))
      const refreshToken = readCookie(req, REFRESH)
      if (!sub && refreshToken) {
        const tokens = await refreshOnce(refreshToken)
        sub = tokens && (await user(tokens.access_token))
        if (tokens && sub) set(res, tokens)
        else clear(res)
      }
      if (sub) {
        res.locals.user = sub
        return next()
      }
      const back = req.method === 'GET' ? safeNext(req.originalUrl) : '/'
      const login = back === '/' ? '/auth/login' : `/auth/login?next=${encodeURIComponent(back)}`
      if (req.get('hx-request')) return void res.status(401).set('HX-Redirect', login).end()
      // A browser (plain forms work without script) goes to sign in; an API call gets a 401 to act on.
      if (req.accepts(['html', 'json']) === 'html') return res.redirect(303, login)
      res.status(401).json({ error: 'Sign in at /auth/login' })
    } catch (e) {
      next(e)
    }
  }

  const router = express.Router()

  router.get('/auth/login', (req, res) => {
    const verifier = randomBytes(32).toString('base64url')
    const state = randomBytes(16).toString('base64url')
    res.cookie(LOGIN, JSON.stringify({ state, verifier, next: safeNext(req.query.next) }), { ...options, maxAge: LOGIN_MINUTES * 60_000 })
    const url = new URL('/authorize', warden.issuer)
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: origin,
      redirect_uri: callback,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource: warden.resource,
      scope,
      state,
    }).toString()
    res.redirect(303, url.href)
  })

  router.get('/auth/callback', async (req, res, next) => {
    try {
      const login = parseLogin(readCookie(req, LOGIN))
      res.clearCookie(LOGIN, options)
      const fail = (status: number, why: string) => res.status(status).type('html').send(`<!doctype html><meta name="viewport" content="width=device-width"><p>${why} <a href="/auth/login">Sign in again</a></p>`)
      // state ties the answer to the browser that asked: a code someone else started can't be landed here.
      if (!login || req.query.state !== login.state || req.query.iss !== warden.issuer) return fail(400, 'That sign-in expired or came from somewhere else.')
      if (typeof req.query.code !== 'string') return fail(403, 'Sign-in was cancelled.')
      const tokens = await token({ grant_type: 'authorization_code', code: req.query.code, redirect_uri: callback, code_verifier: login.verifier })
      if (!tokens || !(await user(tokens.access_token))) return fail(403, "warden didn't sign you in.")
      set(res, tokens)
      res.redirect(303, login.next)
    } catch (e) {
      next(e)
    }
  })

  router.post('/auth/logout', async (req, res, next) => {
    // Only this site's own pages can sign you out (Origin, or Sec-Fetch-Site when a browser leaves Origin out).
    const sameSite = req.get('origin') ? req.get('origin') === origin : req.get('sec-fetch-site') === 'same-origin'
    if (!sameSite) return void res.status(403).type('text/plain').send('Cross-site request refused')
    try {
      const refreshToken = readCookie(req, REFRESH)
      // Ends the grant in warden, not just here: a copied refresh token stops working too.
      if (refreshToken) await fetchFn(new URL('/revoke', warden.issuer), { method: 'POST', body: new URLSearchParams({ token: refreshToken, client_id: origin }) })
      clear(res)
      res.type('html').send('<!doctype html><meta name="viewport" content="width=device-width"><p>Signed out. <a href="/auth/login">Sign in</a></p>')
    } catch (e) {
      next(e)
    }
  })

  return { router, requireUser }
}

function parseLogin(v: string | undefined): { state: string; verifier: string; next: string } | undefined {
  try {
    const login = JSON.parse(v ?? '')
    return typeof login?.state === 'string' && typeof login.verifier === 'string' ? { ...login, next: safeNext(login.next) } : undefined
  } catch {
    return undefined
  }
}

export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.get('cookie') ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim())
      } catch {
        return undefined
      }
    }
  }
  return undefined
}
