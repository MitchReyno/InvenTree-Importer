#!/usr/bin/env node
'use strict'

/**
 * Regenerates the committed test-only VM mTLS pairing fixtures (`a` and `b`) under
 * `intake-server/tests/fixtures/vm-pairing/`.
 *
 * Each pairing has its own throwaway CA and `bench-coordinator` / `bench-guest` leaf
 * certificates valid for 100 years (past 2100). Tests never invoke this script; they
 * copy the committed fixtures via `pairedCertificates` in `tests/support/vm-pairing.ts`.
 */

const { execFileSync } = require('node:child_process')
const { mkdirSync, mkdtempSync, rmSync, copyFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

const FIXTURES_ROOT = resolve(__dirname, '../tests/fixtures/vm-pairing')
const VALID_DAYS = '36525' // 100 years (valid past 2100)
const PAIRINGS = ['a', 'b']
const LEAVES = ['bench-coordinator', 'bench-guest']

function generatePairing(name) {
  const work = mkdtempSync(join(tmpdir(), `vm-pairing-gen-${name}-`))
  try {
    const ssl = (...args) => execFileSync('openssl', args, { cwd: work, stdio: 'ignore' })
    ssl(
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      `/CN=Test CA ${name.toUpperCase()}`,
      '-days',
      VALID_DAYS,
      '-keyout',
      'ca.key',
      '-out',
      'ca.pem',
    )

    const dest = join(FIXTURES_ROOT, name)
    rmSync(dest, { recursive: true, force: true })
    mkdirSync(dest, { recursive: true })
    copyFileSync(join(work, 'ca.pem'), join(dest, 'ca.pem'))

    for (const leaf of LEAVES) {
      const leafWork = join(work, leaf)
      const leafDest = join(dest, leaf)
      mkdirSync(leafWork, { recursive: true })
      mkdirSync(leafDest, { recursive: true })
      ssl(
        'req',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-subj',
        `/CN=${leaf}`,
        '-keyout',
        `${leaf}/key.pem`,
        '-out',
        `${leaf}.csr`,
      )
      ssl(
        'x509',
        '-req',
        '-in',
        `${leaf}.csr`,
        '-CA',
        'ca.pem',
        '-CAkey',
        'ca.key',
        '-CAcreateserial',
        '-days',
        VALID_DAYS,
        '-out',
        `${leaf}/cert.pem`,
      )
      copyFileSync(join(leafWork, 'cert.pem'), join(leafDest, 'cert.pem'))
      copyFileSync(join(leafWork, 'key.pem'), join(leafDest, 'key.pem'))
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

for (const name of PAIRINGS) {
  generatePairing(name)
}
console.log(`Regenerated VM pairing fixtures (${PAIRINGS.join(', ')}) in ${FIXTURES_ROOT}`)
