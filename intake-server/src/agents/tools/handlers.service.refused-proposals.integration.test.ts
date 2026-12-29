import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test } from 'vitest'
import type { ValidationIssue } from '@invimport/contracts'
import { followRefusal, refusedProposals, type KnownSources } from '@invimport/contracts/testing'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { result, tools } from '#test/support/stage-outputs.ts'
import { snapshotOf } from '#test/support/batch-routes.ts'

useSystemClock()

describe('refused proposals', () => {
  test('an Examine session that follows each refusal to the letter publishes its record', async (t) => {
    const batch = await formedBatch(t, { images: true })
    const session = tools(batch)
    const lead = await running(batch.fixture, batch.leadAttempt)
    const lot = await batch.lot('led 0603 red')
    const snapshot = await snapshotOf(batch.fixture, batch.batchId)
    const observation = snapshot.evidence_observations!.find(
      (item) => item.id === lot.evidence_observation_ids![0],
    )!
    // The lead's own turn fetched this photo and was handed it, so the session may cite it.
    const versionId = observation.evidence_version_id
    const { rows } = await batch.fixture.db.pool.query<{ evidence_id: string; sha256: string }>(
      "SELECT evidence_id, encode(blob_digest,'hex') AS sha256 FROM media_version WHERE id=$1",
      [versionId],
    )
    const { evidence_id: evidenceId, sha256 } = rows[0]
    const known: KnownSources = {
      lotId: lot.id,
      observationSetVersion: lot.observation_set_version!,
      observation: { id: observation.id, revision: observation.revision },
      photo: { evidenceId, versionId, sha256 },
      maker: 'Motorola',
    }

    for (const [index, sent] of refusedProposals(known).entries()) {
      const asked: string[] = []
      let args = sent
      let output = await result(session.propose(lead, args))
      assert.strictEqual(output.ok, false, `proposal ${index} is refused as sent`)
      while (!output.ok) {
        const issues = (output as { issues?: ValidationIssue[] }).issues ?? []
        assert.ok(issues.length, `proposal ${index}: ${JSON.stringify(output)}`)
        asked.push(...issues.map((issue) => `${issue.path} ${issue.rule}`))
        assert.ok(asked.length <= 40, `proposal ${index} does not converge: ${asked.join(', ')}`)
        args = followRefusal(args, issues, known)
        output = await result(session.propose(lead, args))
      }
      assert.ok(
        !asked.includes('/proposal/quantity required'),
        `proposal ${index} asked for quantity`,
      )
    }
  })
})
