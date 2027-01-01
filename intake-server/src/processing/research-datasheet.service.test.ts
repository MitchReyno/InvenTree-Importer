import type { PoolClient } from 'pg'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { currentDatasheetUrl, researchDatasheet } from './research-datasheet.service.ts'

const LOT = testId('a', 1)
const URL_ = 'https://maker.example/res.pdf'

const proposal = (value: object) => {
  const value_bytes = Buffer.from(JSON.stringify(value))
  return { value_bytes, value_digest: sha256(value_bytes), stale: false }
}
const research = (datasheet?: object) =>
  proposal({ schema_version: 'research/1', subject_id: LOT, ...(datasheet ? { datasheet } : {}) })

/** A lot whose proposals, newest first, are these. */
function lot(...rows: object[]) {
  const { pool, queries } = fakePool([
    { match: 'FROM public.processing_proposal p', reply: () => rows },
  ])
  return { client: pool as unknown as PoolClient, queries }
}

describe('research-datasheet.service', () => {
  test('the newest Research decides, past proposals of other kinds', async () => {
    const other = proposal({ schema_version: 'images/1' })
    const { client } = lot(
      other,
      research({ url: URL_ }),
      research({ url: 'https://old.example/' }),
    )

    assert.strictEqual(await currentDatasheetUrl(client, LOT), URL_)
    // Research that found none settles it: an older address isn't offered again.
    const none = lot(research(), research({ url: URL_ })).client
    assert.isUndefined(await currentDatasheetUrl(none, LOT))
    assert.isUndefined(await currentDatasheetUrl(lot().client, LOT))
  })

  test('a stale newest Research leaves none, not the one it replaced', async () => {
    const stale = { ...research({ url: URL_ }), stale: true }
    const { client } = lot(stale, research({ url: 'https://old.example/' }))

    assert.isUndefined(await currentDatasheetUrl(client, LOT))
  })

  test('a preparation reads it under the revisions its validation recorded', async () => {
    const { client, queries } = lot(research({ url: URL_ }))
    const facts = { outcome_revision: '3', identity_revision: '2' }

    assert.deepEqual(await researchDatasheet(client, LOT, facts), { url: URL_ })
    assert.includeMembers([...queries.at(-1)!.values], [LOT, '3', '2'])
  })

  test('changed bytes are corrupt', async () => {
    const { client } = lot({ ...research({ url: URL_ }), value_digest: sha256('other') })

    await expect(currentDatasheetUrl(client, LOT)).rejects.toThrow('retained_bytes_corrupt')
  })
})
