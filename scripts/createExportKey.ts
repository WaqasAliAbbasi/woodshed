#!/usr/bin/env node
/**
 * Makes a read-only export key for the owner (OWNER_USER_ID), printed once (only its hash is stored). The key lets
 * another of the owner's apps (life) read their practice sessions from GET /api/export/sessions, and nothing else.
 * Easier: the /export-key page, signed in.
 *
 * In production, inside the container (where OWNER_USER_ID is set):
 *
 *   docker compose exec web node scripts/createExportKey.ts /app/data/woodshed.db life
 */
import { createExportKey } from '../server/auth/exportKey.ts'
import { openDb } from '../server/db.ts'

const [, , dbPath, label] = process.argv
const ownerId = process.env.OWNER_USER_ID
if (!dbPath || !label || !ownerId) {
  console.error('Usage: OWNER_USER_ID=<id> node scripts/createExportKey.ts <path-to-db> <label>')
  process.exit(1)
}

const db = openDb(dbPath)
try {
  console.log(createExportKey(db, ownerId, label))
} finally {
  db.close()
}
