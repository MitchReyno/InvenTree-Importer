import { createPrivateKey, createPublicKey, X509Certificate } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, test } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import { pairedCertificates, type VmPairingName } from '#test/support/vm-pairing.ts'

const PAST_2100 = Date.parse('2100-01-01T00:00:00Z')

async function loadPairing(root: string, pairing: VmPairingName) {
  const dir = join(root, pairing)
  await pairedCertificates(dir, pairing)
  const ca = new X509Certificate(await readFile(join(dir, 'ca.pem')))
  const loadLeaf = async (name: 'bench-coordinator' | 'bench-guest') => {
    const leafDir = join(dir, name)
    const leafCa = await readFile(join(leafDir, 'ca.pem'), 'utf8')
    const cert = new X509Certificate(await readFile(join(leafDir, 'cert.pem')))
    const key = createPrivateKey(await readFile(join(leafDir, 'key.pem')))
    return { leafCa, cert, key }
  }
  return {
    ca,
    caPem: await readFile(join(dir, 'ca.pem'), 'utf8'),
    coordinator: await loadLeaf('bench-coordinator'),
    guest: await loadLeaf('bench-guest'),
  }
}

describe('vm-pairing fixtures', () => {
  test('both pairings verify against their own CA, match their keys, stay valid past 2100, and are mutually untrusted', async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'vm-pairing-test-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))

    const a = await loadPairing(root, 'a')
    const b = await loadPairing(root, 'b')

    for (const [label, item] of [
      ['a', a],
      ['b', b],
    ] as const) {
      assert.isTrue(item.ca.verify(item.ca.publicKey), `${label} CA self-verifies`)
      assert.isAbove(Date.parse(item.ca.validTo), PAST_2100, `${label} CA valid past 2100`)

      for (const [role, leaf] of [
        ['bench-coordinator', item.coordinator],
        ['bench-guest', item.guest],
      ] as const) {
        assert.strictEqual(leaf.leafCa, item.caPem, `${label} ${role} ca.pem matches root ca.pem`)
        assert.isTrue(leaf.cert.verify(item.ca.publicKey), `${label} ${role} verifies against CA`)
        assert.isTrue(leaf.cert.checkIssued(item.ca), `${label} ${role} issued by CA`)
        assert.strictEqual(leaf.cert.subject, `CN=${role}`, `${label} ${role} CN`)
        assert.isAbove(Date.parse(leaf.cert.validTo), PAST_2100, `${label} ${role} valid past 2100`)
        assert.isTrue(
          leaf.cert.publicKey.equals(createPublicKey(leaf.key)),
          `${label} ${role} key matches cert`,
        )
      }
    }

    assert.notStrictEqual(a.ca.fingerprint256, b.ca.fingerprint256)
    assert.isFalse(a.coordinator.cert.verify(b.ca.publicKey))
    assert.isFalse(a.guest.cert.verify(b.ca.publicKey))
    assert.isFalse(b.coordinator.cert.verify(a.ca.publicKey))
    assert.isFalse(b.guest.cert.verify(a.ca.publicKey))
  })
})
