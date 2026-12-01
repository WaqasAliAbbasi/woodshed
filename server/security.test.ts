import assert from 'node:assert/strict'
import type { Request, Response } from 'express'
import { test } from 'vitest'
import { sameOrigin } from './security.ts'

const check = sameOrigin(new URL('https://woodshed.example'))

function run(method: string, headers: Record<string, string>) {
  let status = 0
  let passed = false
  const req = { method, get: (n: string) => headers[n.toLowerCase()] } as unknown as Request
  const res = { status: (s: number) => ((status = s), res), json: () => res } as unknown as Response
  check(req, res, () => void (passed = true))
  return passed ? 'next' : status
}

test('writes from this origin pass', () => {
  assert.equal(run('POST', { origin: 'https://woodshed.example' }), 'next')
  assert.equal(run('DELETE', { 'sec-fetch-site': 'same-origin' }), 'next')
})

test('writes from elsewhere, a sibling subdomain included, are refused', () => {
  assert.equal(run('POST', { origin: 'https://read.example' }), 403)
  assert.equal(run('PATCH', { origin: 'https://evil.woodshed.example' }), 403)
  assert.equal(run('PUT', { 'sec-fetch-site': 'same-site' }), 403)
  assert.equal(run('POST', {}), 403)
})

test('reads are not checked', () => {
  assert.equal(run('GET', { origin: 'https://read.example' }), 'next')
})
