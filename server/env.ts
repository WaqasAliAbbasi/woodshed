/**
 * Reads and validates the process environment once, at boot — imported only
 * by `index.ts`. Every other server module receives what it needs as a
 * plain argument instead of importing this directly.
 */
export interface Env {
  port: number
  isProduction: boolean
  dbPath: string
  /** The canonical public origin — /mcp under it is the resource warden issues tokens for, and it decides whether cookies get the `Secure` flag. Must be the real HTTPS origin in production. */
  publicUrl: string
  /** warden's origin (WARDEN_URL): the only sign-in, for the web app and Claude (see warden.ts). */
  wardenUrl: string
  /** OWNER_USER_ID: the `users` row everything acts as (see auth/owner.ts). */
  ownerId: string
}

export function loadEnv(): Env {
  const port = Number(process.env.PORT ?? 3000)
  const { WARDEN_URL, OWNER_USER_ID } = process.env
  if (!WARDEN_URL) throw new Error('WARDEN_URL is required (the sign-in, e.g. https://warden.waqasali.dev)')
  if (!OWNER_USER_ID) throw new Error('OWNER_USER_ID is required (the users row everything acts as)')
  return {
    port,
    isProduction: process.env.NODE_ENV === 'production',
    dbPath: process.env.DB_PATH ?? './data/woodshed.db',
    publicUrl: process.env.PUBLIC_URL ?? `http://localhost:${port}`,
    wardenUrl: WARDEN_URL.replace(/\/$/, ''),
    ownerId: OWNER_USER_ID,
  }
}
