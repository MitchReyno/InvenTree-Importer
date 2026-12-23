import { createHash } from 'node:crypto'
import { assert, test } from 'vitest'
import { sha256Hex } from './sha256.ts'

// FIPS 180-2 appendix B and the NIST example vectors, written out rather than computed.
const KNOWN_ANSWERS: [string, string][] = [
  ['', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['abc', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  [
    'abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq',
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  ],
  [
    'abcdefghbcdefghicdefghijdefghijkefghijklfghijklmghijklmnhijklmnoijklmnopjklmnopqklmnopqrlmnopqrsmnopqrstnopqrstu',
    'cf5b16a778af8380036ce59e7b0492370b249b11e8f07a51afac45037afee9d1',
  ],
  ['a'.repeat(1_000_000), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0'],
]

test('SHA-256 gives the published digests', () => {
  for (const [message, digest] of KNOWN_ANSWERS) {
    assert.strictEqual(sha256Hex(message), digest, `${message.slice(0, 20)}…`)
  }
})

test('SHA-256 hashes text as UTF-8 at every padding boundary', () => {
  // Lengths around the 56- and 64-byte block boundaries, with characters of 1 to 4 bytes.
  const pieces = ['a', 'é', '€', '𝄞', '"', '\\', '\u0000']
  for (let length = 0; length < 140; length += 1) {
    const text = Array.from({ length }, (_, index) => pieces[index % pieces.length]).join('')
    const expected = createHash('sha256').update(text, 'utf8').digest('hex')
    assert.strictEqual(sha256Hex(text), expected, `length ${length}`)
  }
})

test('a lone surrogate hashes as the replacement character, as UTF-8 encoding writes it', () => {
  const expected = createHash('sha256').update('\uFFFD', 'utf8').digest('hex')
  assert.strictEqual(sha256Hex('\uD800'), expected)
})
