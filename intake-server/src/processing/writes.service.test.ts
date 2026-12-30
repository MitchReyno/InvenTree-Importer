import { fakePool } from '@invimport/test-kit/fake-pool'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { insertsInto } from '#test/support/fake-media-batch.ts'
import { proposalsNamingSources } from '#test/support/named-sources.ts'
import { sealed } from './model.ts'
import { proposalLinks } from './provenance.ts'
import { addProposal } from './writes.service.ts'

describe('addProposal', () => {
  test('stores each output with what it relies on and a link to every source it names', async () => {
    for (const proposal of proposalsNamingSources()) {
      const { pool, queries } = fakePool([{ match: 'insert into', reply: () => [] }])
      const client = await pool.connect()
      const id = testId('d', 1)
      const value = sealed(proposal)

      await addProposal(client, proposal, {
        id,
        attemptId: testId('d', 2),
        messageId: testId('d', 3),
        valueBytes: value.bytes,
        valueDigest: value.digest,
      })

      const [stored, ...others] = insertsInto(queries, 'processing_proposal')
      assert.lengthOf(others, 0)
      assert.strictEqual(stored!.id, id)
      assert.deepEqual(JSON.parse(stored!.relies_on as string), proposal.relies_on)
      const links = insertsInto(queries, 'processing_proposal_link')
      assert.deepEqual(
        links.map((row) => [row.proposal_id, row.relation, row.kind, row.source_id]),
        proposalLinks(proposal).map((link) => [id, link.relation, link.kind, link.sourceId]),
      )
      assert.deepEqual(
        links.flatMap((row) => (row.version === undefined ? [] : [String(row.version)])),
        ['9007199254740993'],
      )
    }
  })
})
