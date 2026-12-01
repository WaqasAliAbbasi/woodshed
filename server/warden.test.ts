// @vitest-environment node
import assert from 'node:assert/strict'
import { test } from 'vitest'
import { InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js'
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose'
import { wardenVerifier } from './warden.ts'

const warden = { issuer: 'https://warden.example', resource: 'https://woodshed.example/mcp' }
const { publicKey, privateKey } = await generateKeyPair('EdDSA')
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), alg: 'EdDSA' }] })
const verifier = wardenVerifier(warden, keys)

function token(claims: Record<string, unknown> = {}, typ = 'at+jwt') {
  const exp = Math.floor(Date.now() / 1000) + 600
  return new SignJWT({ iss: warden.issuer, aud: warden.resource, sub: 'owner', exp, client_id: 'claude', scope: 'woodshed:all', ...claims })
    .setProtectedHeader({ alg: 'EdDSA', typ })
    .sign(privateKey)
}

test("accepts warden's token for this app", async () => {
  const info = await verifier.verifyAccessToken(await token())
  assert.deepEqual([info.clientId, info.scopes, info.extra?.sub], ['claude', ['woodshed:all'], 'owner'])
})

test("refuses a token for another app, from another issuer, of another type, or expired", async () => {
  for (const bad of [
    await token({ aud: 'https://mailbox.example/mcp' }),
    await token({ iss: 'https://evil.example' }),
    await token({}, 'JWT'),
    await token({ exp: Math.floor(Date.now() / 1000) - 60 }),
  ]) {
    await assert.rejects(verifier.verifyAccessToken(bad), InvalidTokenError)
  }
})
