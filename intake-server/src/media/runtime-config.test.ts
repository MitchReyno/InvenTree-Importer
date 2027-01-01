import { assert, describe, test } from 'vitest'
import { mediaRuntimeConfig } from './runtime-config.ts'

const environment = {
  INTAKE_DATABASE_URL: 'postgresql://127.0.0.1:5432/intake_main',
  INTAKE_BLOB_ROOT: 'blobs',
}

describe('runtime-config', () => {
  test('both settings must be given, and are used as given', () => {
    assert.deepEqual(mediaRuntimeConfig(environment), {
      databaseUrl: environment.INTAKE_DATABASE_URL,
      blobRoot: 'blobs',
    })
    for (const change of [
      { INTAKE_DATABASE_URL: undefined },
      { INTAKE_BLOB_ROOT: undefined },
      { INTAKE_BLOB_ROOT: ' ' },
    ]) {
      assert.throws(
        () => mediaRuntimeConfig({ ...environment, ...change }),
        'explicit_media_runtime_configuration_required',
      )
    }
  })

  test('only a PostgreSQL server on this machine is used', () => {
    for (const url of ['postgres://localhost/a', 'postgresql://[::1]/a']) {
      assert.strictEqual(
        mediaRuntimeConfig({ ...environment, INTAKE_DATABASE_URL: url }).databaseUrl,
        url,
      )
    }
    for (const url of ['postgresql://db.example/a', 'mysql://127.0.0.1/a']) {
      assert.throws(
        () => mediaRuntimeConfig({ ...environment, INTAKE_DATABASE_URL: url }),
        'local_intake_database_required',
      )
    }
  })
})
