import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { manualFixture } from '#test/support/manual.ts'
import { compatibleSchema } from '#/operations/compatibility.service.ts'
import { registerReadiness } from '#/operations/readiness.ts'
import { createServer } from '#/api/server.ts'

useSystemClock()

describe('operations', () => {
  test('readiness is read-only, redacted and refuses incompatible schema or context', async () => {
    const fixture = await manualFixture()
    const app = createServer(fixture.config)
    registerReadiness(app, fixture.api.pool, fixture.config, false, 'synthetic-session/1')
    try {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/readiness',
        headers: { host: new URL(fixture.config.origin).host },
      })
      assert.strictEqual(response.statusCode, 200, response.body)
      assert.strictEqual(response.json().web, 'unavailable')
      assert.strictEqual(response.json().identity, 'development_key')
      // Started without a deployment, as a read-only target is, approvals write nowhere.
      assert.strictEqual(response.json().apply, 'separately-supervised')
      assert.strictEqual(response.json().apply_target, 'none')
      const ownedApp = createServer(fixture.config)
      registerReadiness(
        ownedApp,
        fixture.api.pool,
        fixture.config,
        false,
        'synthetic-session/1',
        fixture.config.deploymentId,
      )
      try {
        const owned = await ownedApp.inject({
          method: 'GET',
          url: '/api/v1/readiness',
          headers: { host: new URL(fixture.config.origin).host },
        })
        assert.strictEqual(owned.json().apply_target, 'owned_test')
        assert.strictEqual(owned.body.includes(fixture.fake.origin), false)
      } finally {
        await ownedApp.close()
      }
      // The VM stage profile gives sessions web access, so Settings › Agents enables the Web
      // research switches.
      const vmApp = createServer(fixture.config)
      registerReadiness(vmApp, fixture.api.pool, fixture.config, false, 'shared-vm-agent/4')
      try {
        const vm = await vmApp.inject({
          method: 'GET',
          url: '/api/v1/readiness',
          headers: { host: new URL(fixture.config.origin).host },
        })
        assert.strictEqual(vm.json().web, 'available')
      } finally {
        await vmApp.close()
      }
      assert.strictEqual(response.body.includes(fixture.config.apiKey), false)
      assert.strictEqual(response.body.includes(fixture.db.url), false)
      const shadow = await fixture.db.pool.connect()
      try {
        await shadow.query(
          'CREATE TEMP TABLE schema_migration AS SELECT * FROM public.schema_migration',
        )
        await fixture.db.pool.query(
          'UPDATE public.schema_migration SET sha256=$1 WHERE name=(SELECT min(name) FROM public.schema_migration)',
          ['0'.repeat(64)],
        )
        assert.strictEqual(
          await compatibleSchema(shadow),
          false,
          'temporary valid hashes cannot hide public migration drift',
        )
      } finally {
        shadow.release(true)
      }
      assert.strictEqual(await compatibleSchema(fixture.api.pool), false)
      const stale = await app.inject({
        method: 'GET',
        url: '/api/v1/readiness',
        headers: { host: new URL(fixture.config.origin).host },
      })
      assert.strictEqual(stale.statusCode, 503)
      assert.strictEqual(
        (await fixture.fake.records()).filter((row) => row.method === 'POST').length,
        0,
      )
    } finally {
      await app.close()
      await fixture.dispose()
    }
  })
})
