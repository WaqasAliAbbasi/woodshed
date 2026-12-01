// woodshed has one user, the owner (OWNER_USER_ID, a `users` row), and everything acts as them. Who may act as the owner
// is warden's to say: signing in, for the web app and Claude alike, happens there (see ../warden.ts). The data stays
// scoped by user id (queries.ts), so nothing else changed shape.
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Request, RequestHandler } from 'express'

// Routes read the user off `req.userId`, set by `asOwner` below, the way the MCP SDK puts `req.auth` on a request.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      userId?: string
    }
  }
}

/** A `users` row. Logins are warden's, so there is no password: the column is left empty. */
export function insertUser(db: DatabaseSync, username: string, id: string = randomUUID()): string {
  db.prepare("INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, '', ?)").run(id, username, Date.now())
  return id
}

/** At boot. A fresh database gets the owner's row; an existing one must already have it, or a mistyped OWNER_USER_ID
 * would quietly show an empty library instead of yours. */
export function ensureOwner(db: DatabaseSync, ownerId: string): void {
  if (db.prepare('SELECT 1 FROM users WHERE id = ?').get(ownerId)) return
  if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) throw new Error(`OWNER_USER_ID ${ownerId} is not a user in this database`)
  insertUser(db, 'owner', ownerId)
}

/** After warden's requireUser: the request acts as the owner. */
export const asOwner = (ownerId: string): RequestHandler => (req, _res, next) => {
  req.userId = ownerId
  next()
}

/** The user a request acts as. Only reachable behind `asOwner`; throwing beats silently acting as nobody. */
export function getUserId(req: Request): string {
  if (!req.userId) throw new Error('getUserId called on a route without asOwner')
  return req.userId
}
