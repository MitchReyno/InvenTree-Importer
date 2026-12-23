import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, assert, beforeAll, describe, expect, test } from 'vitest'
import {
  environmentSecrets,
  generatePassword,
  processRedactor,
  readMountedSecret,
  readSecretFile,
  registerConfigSecrets,
  registerEnvironmentSecrets,
  registerSecret,
  rolePasswordSql,
  secretFromUrl,
  urlPasswords,
} from './secrets.ts'

// The registry is the process's own and nothing leaves it, so every case plants its own values.
const redact = (text: string) => processRedactor().redact(text)

describe('secrets', () => {
  let directory: string

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'secrets-'))
  })

  afterAll(() => rmSync(directory, { recursive: true, force: true }))

  test('a registered credential is returned unchanged and redacted by its kind', () => {
    assert.strictEqual(redact('see plain-one'), 'see plain-one')
    assert.strictEqual(registerSecret('plain-one', 'channel secret'), 'plain-one')
    assert.strictEqual(redact('see plain-one'), 'see [redacted: channel secret]')
  })

  test('a database URL gives up its userinfo and query passwords, decoded', () => {
    assert.deepEqual(urlPasswords('postgresql://u:p%40ss@h/db?password=second'), ['p@ss', 'second'])
    assert.deepEqual(urlPasswords('postgresql://u:%E0%A4@h/db'), ['%E0%A4'])
    assert.deepEqual(urlPasswords('postgresql://u@h/db'), [])
    assert.deepEqual(urlPasswords('not a url'), [])
  })

  test('registering a URL hides its password wherever it appears next', () => {
    const url = 'postgresql://u:planted-two@h/db'

    assert.strictEqual(secretFromUrl(url), url)
    assert.notInclude(redact('login failed for planted-two'), 'planted-two')
  })

  test('a private configuration is registered at any depth by its key names', () => {
    registerConfigSecrets({
      databaseUrl: 'postgresql://u:planted-three@h/db',
      profile: { credential: 'planted-four', origin: 'kept-origin' },
      tokens: ['planted-five', { readKey: 'planted-six' }],
      apiKey: 'planted-seven',
      monkey: 'kept-monkey',
      password: '',
      token: 8,
    })
    const line = redact(
      'planted-three planted-four planted-five planted-six planted-seven kept-origin kept-monkey',
    )

    assert.notInclude(line, 'planted')
    assert.include(line, 'kept-origin kept-monkey')
    registerConfigSecrets(null)
    assert.strictEqual(redact('text'), 'text')
  })

  test('a generated password is random, long and already registered', () => {
    const first = generatePassword()

    assert.match(first, /^[0-9a-f]{48}$/)
    assert.notStrictEqual(first, generatePassword())
    assert.strictEqual(redact(`x ${first}`), 'x [redacted: database password]')
  })

  test('a secret file is trimmed and registered', async () => {
    const path = join(directory, 'secret')
    writeFileSync(path, '  planted-eight\n')

    assert.strictEqual(await readSecretFile(path, 'api key'), 'planted-eight')
    assert.strictEqual(redact('planted-eight'), '[redacted: api key]')
    await expect(readSecretFile(join(directory, 'none'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  test('a mounted secret name cannot leave its directory', () => {
    for (const name of ['', '../etc/passwd', 'a/b', 'Upper', 'a1', 'a\n']) {
      assert.throws(() => readMountedSecret(name), 'invalid_secret_name')
    }
  })

  test('a role password is quoted, and only a plain role name is accepted', () => {
    const password = registerSecret("it's", 'database password')

    assert.strictEqual(
      rolePasswordSql('intake_1', password),
      "ALTER ROLE intake_1 PASSWORD 'it''s'",
    )
    for (const role of ['', '1a', 'Role', 'a b', 'a;drop', 'a"', 'a\n']) {
      assert.throws(() => rolePasswordSql(role, password), 'invalid_role_name')
    }
  })

  test('named variables count at any length, credential-looking ones only when long', () => {
    assert.deepEqual(
      environmentSecrets({
        ANTHROPIC_API_KEY: 'abc',
        SOME_TOKEN: '12345678',
        OTHER_TOKEN: '1234567',
        INTAKE_DATABASE_URL: 'postgresql://u:pw@h/db',
        HOME: '/home/someone',
        OPENAI_API_KEY: '',
        EMPTY: undefined,
      }),
      [
        { value: 'abc', kind: 'api key' },
        { value: '12345678', kind: 'secret' },
        { value: 'pw', kind: 'database password' },
      ],
    )
  })

  test('registering an environment redacts what it held', () => {
    registerEnvironmentSecrets({ INTAKE_INVENTREE_TOKEN: 'planted-nine' })

    assert.strictEqual(redact('planted-nine'), '[redacted: inventory token]')
  })
})
