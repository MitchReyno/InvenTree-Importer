import { assert, describe, test } from 'vitest'
import { devConfig } from '#/config.ts'
import { accessSettings } from './settings.ts'

describe('access settings', () => {
  const complete = {
    INTAKE_ACCESS_MODE: 'inventree-login',
    INTAKE_SIGN_IN_ISSUER: 'https://inventree.example/o',
    INTAKE_SIGN_IN_CLIENT_ID: 'bench-intake',
    INTAKE_SECRETS_DIR: '/var/lib/bench-intake/secrets',
    INTAKE_DATABASE_URL: 'postgresql://db.example/intake',
    INTAKE_DEV_API_KEY: 'read-token',
    INTAKE_CREDENTIAL_REF: 'reader-v1',
    INTAKE_READ_ORIGIN: 'https://inventree.example',
  }
  const settings = (changes: NodeJS.ProcessEnv = {}) => {
    const env = { ...complete, ...changes }
    return accessSettings(env, devConfig(env))
  }

  test('the development key stays the default, and an unknown mode refuses to start', () => {
    assert.deepStrictEqual(settings({ INTAKE_ACCESS_MODE: undefined }), { mode: 'development-key' })
    assert.throws(() => settings({ INTAKE_ACCESS_MODE: 'open' }), 'invalid_access_mode')
  })

  test('complete settings give the issuer, client and public origins', () => {
    const origins = 'https://bench.tailnet.example, http://127.0.0.1:4310'
    assert.deepStrictEqual(settings({ INTAKE_PUBLIC_ORIGINS: origins }), {
      mode: 'inventree-login',
      signIn: {
        issuer: 'https://inventree.example/o',
        clientId: 'bench-intake',
        publicOrigins: ['http://127.0.0.1:4310', 'https://bench.tailnet.example'],
      },
      missing: [],
    })
  })

  test('each absent setting is named, and never falls back to the development key', () => {
    for (const name of Object.keys(complete).filter((key) => key !== 'INTAKE_ACCESS_MODE')) {
      assert.deepStrictEqual(
        settings({ [name]: undefined }),
        { mode: 'inventree-login', signIn: undefined, missing: [name] },
        name,
      )
    }
  })

  test('an issuer on another server than the reads isn’t set up', () => {
    const other = settings({ INTAKE_READ_ORIGIN: 'https://other.example' })
    assert.deepInclude(other, { signIn: undefined, missing: ['INTAKE_READ_ORIGIN'] })
  })

  test('a malformed or retired setting refuses to start', () => {
    const refused: [NodeJS.ProcessEnv, string][] = [
      ...[
        'http://inventree.example/o',
        'https://user:pw@inventree.example/o',
        'https://inventree.example/o?x=1',
        'inventree.example',
      ].map((issuer): [NodeJS.ProcessEnv, string] => [
        { INTAKE_SIGN_IN_ISSUER: issuer },
        'invalid_sign_in_issuer',
      ]),
      [{ INTAKE_SIGN_IN_CLIENT_ID: 'two words' }, 'invalid_sign_in_client'],
      [{ INTAKE_OWNER_USER_ID: '7' }, 'retired_setting_INTAKE_OWNER_USER_ID'],
      [
        { INTAKE_OWNER_USER_ID: '7', INTAKE_ACCESS_MODE: 'development-key' },
        'retired_setting_INTAKE_OWNER_USER_ID',
      ],
      ...['http://bench.example', 'https://bench.example/', 'bench.example', 'null'].map(
        (origin): [NodeJS.ProcessEnv, string] => [
          { INTAKE_PUBLIC_ORIGINS: origin },
          'invalid_public_origin',
        ],
      ),
    ]
    for (const [changes, code] of refused) {
      assert.throws(() => settings(changes), code, JSON.stringify(changes))
    }
    assert.isDefined(settings({ INTAKE_SIGN_IN_ISSUER: 'http://127.0.0.1:4320/o' }))
  })
})
