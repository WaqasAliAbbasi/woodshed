import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import { asOwner, ensureOwner } from './auth/owner.ts'
import { openDb } from './db.ts'
import { sameOrigin, securityHeaders } from './security.ts'
import { loadEnv } from './env.ts'
import { createMcpRouter } from './mcp.ts'
import { protectedResourceRouter, webSignIn } from './warden.ts'
import { backfillSessions } from './queries.ts'
import { createExportRouter } from './routes/export.ts'
import { createAttemptsRouter } from './routes/attempts.ts'
import { createCollectionsRouter } from './routes/collections.ts'
import { createPathRouter } from './routes/path.ts'
import { createPiecesRouter } from './routes/pieces.ts'
import { createSectionsRouter } from './routes/sections.ts'
import { createSessionsRouter } from './routes/sessions.ts'
import { mountSpaFallback, mountStaticAssets } from './static.ts'

const here = dirname(fileURLToPath(import.meta.url))
const distDir = join(here, '..', 'dist')

const env = loadEnv()
const db = openDb(env.dbPath)
// The data-level expand step for the attempts.session_id column added in
// db.ts's ADDED_COLUMNS — see backfillSessions's own doc comment for why
// this is safe to run on every boot rather than gated behind a
// once-ever flag.
backfillSessions(db)
ensureOwner(db, env.ownerId)
const publicUrl = new URL(env.publicUrl)

const app = express()
// One hop: Traefik. Without this, req.protocol and req.ip would read
// Traefik's view (plain HTTP, its own address) instead of the client's.
app.set('trust proxy', 1)
app.disable('x-powered-by')
app.use(securityHeaders)

// Static assets and the manifest/icons first, so they're served without
// ever reaching auth middleware — see static.ts's own doc comment.
mountStaticAssets(app, distDir)

// For deploys, ahead of any auth. `sha` is the commit the image was built from
// (GIT_SHA, a build arg), so a deploy can wait until the new release is the
// one answering.
app.get('/health', (_req, res) => void res.json({ ok: true, sha: process.env.GIT_SHA ?? 'unknown' }))

// ---- Signing in: warden, for the web app and Claude alike (see warden.ts) ----
//
// One user, the owner (auth/owner.ts): whoever warden signs in acts as them.
// No passwords, signup or sessions here.

const warden = { issuer: env.wardenUrl, resource: new URL('/mcp', publicUrl).href }
const signIn = webSignIn(warden, 'woodshed:all')
app.use(signIn.router)
const owner = [signIn.requireUser, asOwner(env.ownerId)]
// Before the body is read: a write from another site is refused without parsing anything.
const writes = sameOrigin(publicUrl)

// ---- App API — every /api/* route below this line requires a sign-in ----

// Read-only export for the user's other apps: its own key auth, so it comes before the sign-in guard.
app.use(createExportRouter(db, [writes, ...owner]))
app.use('/api', writes, express.json({ limit: '15mb' }), ...owner)
app.use(createPiecesRouter(db))
app.use(createSectionsRouter(db))
app.use(createAttemptsRouter(db))
app.use(createSessionsRouter(db))
app.use(createPathRouter(db))
app.use(createCollectionsRouter(db))

// ---- MCP: /mcp, authorized by warden (see warden.ts) ----

app.use(protectedResourceRouter(warden, ['woodshed:all'], 'Woodshed'))
app.use(createMcpRouter(db, warden, env.ownerId))

// ---- SPA fallback — must be last; see static.ts's doc comment ----

mountSpaFallback(app, distDir)

const server = app.listen(env.port, () => {
  console.log(`woodshed listening on :${env.port} (${env.isProduction ? 'production' : 'development'})`)
})

// Docker sends SIGTERM on `docker compose down`/a redeploy — close the
// listener and the DB handle cleanly instead of relying on the process
// being killed out from under an in-flight SQLite write.
process.on('SIGTERM', () => {
  server.close(() => {
    db.close()
    process.exit(0)
  })
})
