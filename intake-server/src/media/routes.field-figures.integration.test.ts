import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { publishedFieldFigure, temporaryStore } from '#test/support/field-figures.ts'

useSystemClock()

describe('media routes', () => {
  test('a field-question figure route takes only an asked field, an index up to five and a size', async (t) => {
    const { batch, proposalId } = await publishedFieldFigure(t)
    const { fixture, batchId } = batch
    const store = await temporaryStore(t, fixture.db.pool)
    await fixture.stop()
    await fixture.start({ mediaStore: store })
    const served = async (path: string) => {
      const response = await fetch(
        `${fixture.config.origin}/api/v1/batches/${batchId}/processing/proposals/${proposalId}/figures/${path}`,
        { headers: { origin: fixture.config.origin } },
      )
      return { status: response.status, body: await response.text() }
    }

    const preparing = await served('quantity/1/view')
    assert.strictEqual(preparing.status, 409)
    assert.match(preparing.body, /figure_preparing/)
    assert.strictEqual((await served('quantity/1/thumb')).status, 409)
    for (const path of [
      'packaging/1/view',
      'notes/1/view',
      'quantity/6/view',
      'quantity/0/view',
      'quantity/1/full',
    ]) {
      assert.strictEqual((await served(path)).status, 404, path)
    }
  })
})
