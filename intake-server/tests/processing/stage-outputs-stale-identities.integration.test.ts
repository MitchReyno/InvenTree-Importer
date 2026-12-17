import { useSystemClock } from '#test/support/clocks.ts'
// Identity, lot and Part changes, and what relied on the earlier ones.
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { transaction } from '#/db/database.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { operatorReviewService } from '#/operator-review/operator-review.service.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import {
  changeStales,
  citations,
  edit,
  inputOf,
  result,
  revisions,
  snapshotOf,
  stageJob,
  tools,
  type StaleCase,
} from '#test/support/stage-outputs.ts'

useSystemClock()

describe('stage-outputs-stale-identities', () => {
  test('a /7 identity can’t rely on one it retires, and what relied on the retired one is told', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt, leadJob } = batch
    const session = tools(batch)
    const led = await batch.lot('led 0603 red')
    const crystal = await batch.lot('16 mhz crystal')
    const [earlier] = (
      await inputOf(fixture, (await stageJob(batch, 'led 0603 red', 'research')).attemptId)
    ).manifest.pinned_proposal_ids
    const lead = await running(fixture, leadAttempt)
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const ledIdentity = (extra: object[]) => ({
      proposal: {
        schema_version: 'examine-identity/1',
        subject_id: led.id,
        summary: 'Red 0603 LEDs.',
        sources: [note],
        relies_on: {
          fields: ['markings', 'identity'],
          sources: [
            note,
            { kind: 'observation_set', lot_id: led.id, version: led.observation_set_version },
            ...extra,
          ],
        },
        markings: [{ observation_id: led.evidence_observation_ids![0], text: ['LED 0603 red'] }],
        candidates: [],
      },
    })
    // An identity that doesn't cite its lot's observation set couldn't replace the one the LED's
    // successors are queued on, so it is refused and they stay as they were.
    const queuedBefore = await batch.successors(led.id)
    const { proposal } = ledIdentity([])
    const unset = await result(
      session.propose(lead, {
        proposal: { ...proposal, relies_on: { ...proposal.relies_on, sources: [note] } },
      }),
    )
    assert.strictEqual(unset.error, 'validation_failed', JSON.stringify(unset))
    assert.match(String(unset.message), /observation set/)
    assert.deepEqual(await batch.successors(led.id), queuedBefore)
    const onItself = await result(
      session.propose(lead, ledIdentity([{ kind: 'proposal', proposal_id: earlier }])),
    )
    assert.strictEqual(onItself.error, 'validation_failed')
    assert.deepEqual(
      (onItself.issues ?? []).map((issue) => issue.path),
      ['/proposal/relies_on/sources/2'],
    )
    // The lead's crystal identity relies on the LED's; republishing the LED's makes it stale too.
    const dependent = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/1',
          subject_id: crystal.id,
          summary: 'A crystal beside the LEDs.',
          sources: [note],
          relies_on: {
            fields: ['markings'],
            sources: [note, { kind: 'proposal', proposal_id: earlier }],
          },
          markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(dependent.ok, true, JSON.stringify(dependent))
    // Nor on what was built on the one it retires: the earlier identity and the successors pinned
    // to it stay as they were.
    const successorsBefore = await batch.successors(led.id)
    // However long the chain: nine proposals each relying on the one before.
    let link = String(dependent.id)
    for (let hop = 0; hop < 9; hop += 1) {
      const next = await result(
        session.propose(lead, {
          proposal: {
            schema_version: 'examine-identity/1',
            subject_id: crystal.id,
            summary: `Link ${hop}.`,
            sources: [note],
            relies_on: {
              fields: ['markings'],
              sources: [note, { kind: 'proposal', proposal_id: link }],
            },
            markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
            candidates: [],
          },
        }),
      )
      assert.strictEqual(next.ok, true, JSON.stringify(next))
      link = String(next.id)
    }
    const onChain = await result(
      session.propose(lead, ledIdentity([{ kind: 'proposal', proposal_id: link }])),
    )
    assert.deepEqual(
      (onChain.issues ?? []).map((issue) => issue.path),
      ['/proposal/relies_on/sources/2'],
    )
    const untouched = await fixture.db.pool.query(
      'SELECT 1 FROM processing_proposal_stale WHERE proposal_id = ANY($1::uuid[])',
      [[earlier, dependent.id]],
    )
    assert.strictEqual(untouched.rowCount, 0)
    assert.deepEqual(
      (await batch.successors(led.id)).map((row) => row.attempt_id),
      successorsBefore.map((row) => row.attempt_id),
    )
    const republished = await result(session.propose(lead, ledIdentity([])))
    assert.strictEqual(republished.ok, true, JSON.stringify(republished))
    const stale = await fixture.db.pool.query<{ proposal_id: string; reason: string }>(
      'SELECT proposal_id, reason FROM processing_proposal_stale WHERE proposal_id = ANY($1::uuid[]) ORDER BY proposal_id',
      [[earlier, dependent.id]],
    )
    assert.deepEqual(
      stale.rows.map((row) => row.reason),
      ['source_superseded', 'source_superseded'],
    )
    const told = (await revisions(fixture, leadJob)).at(-1)!
    assert.ok(
      told.changes.some(
        (change) => change.kind === 'proposal' && change.proposal_id === dependent.id,
      ),
      JSON.stringify(told.changes),
    )
    assert.ok(batchId)
  })

  test('an identity citing the set of a lot split in Review isn’t current, and can’t be published again', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const session = tools(batch)
    const led = await batch.lot('led 0603 red')
    const crystal = await batch.lot('16 mhz crystal')
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const beside = {
      proposal: {
        schema_version: 'examine-identity/1',
        subject_id: crystal.id,
        summary: 'A crystal, beside the LEDs.',
        sources: [note],
        relies_on: {
          fields: ['markings', 'identity'],
          sources: [
            note,
            {
              kind: 'observation_set',
              lot_id: crystal.id,
              version: crystal.observation_set_version,
            },
            { kind: 'observation_set', lot_id: led.id, version: led.observation_set_version },
          ],
        },
        markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
        candidates: [],
      },
    }
    const published = await result(session.propose(await running(fixture, leadAttempt), beside))
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const current = await snapshotOf(fixture, batchId)
    await operatorReviewService(fixture.db.pool, fixture.config).restructure(
      batchId,
      randomUUID(),
      {
        expected_revision: current.revision,
        preview: false,
        change: {
          kind: 'split_lot',
          lot_id: led.id,
          children: [
            { label: 'LED half A', quantity: '250' },
            { label: 'LED half B', quantity: '250' },
          ],
        },
      },
    )
    const facts = await transaction(fixture.runner.pool, (client) =>
      proposalCurrentnessFacts(client, batchId, [String(published.id)]),
    )
    assert.notStrictEqual(facts.get(String(published.id))?.stale, null)
    const again = await result(session.propose(await running(fixture, leadAttempt), beside))
    assert.strictEqual(again.error, 'stale', JSON.stringify(again))
    assert.strictEqual(
      await runSessionTurn(batch.deps, research.attemptId, new AbortController().signal),
      'cancelled',
    )
  })

  test('an answer about a draft Part stales the identities of the lots linked to it, not others', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const session = tools(batch)
    const crystal = await batch.lot('16 mhz crystal')
    // The crystal lot is linked to a draft Part.
    const withPart = await edit(fixture, batchId, { kind: 'add_part', label: 'Draft crystal' })
    const partId = withPart.parts.at(-1)!.id
    await edit(fixture, batchId, { kind: 'lot', id: crystal.id, part_subject_id: partId })
    // The lead publishes the crystal's identity again, and Research is queued on it.
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const linked = (await snapshotOf(fixture, batchId)).lots.find((lot) => lot.id === crystal.id)!
    const lead = await running(fixture, leadAttempt)
    const identity = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/1',
          subject_id: crystal.id,
          summary: 'A 16 MHz crystal.',
          sources: [note],
          relies_on: {
            fields: ['markings', 'identity'],
            sources: [
              note,
              {
                kind: 'observation_set',
                lot_id: crystal.id,
                version: linked.observation_set_version,
              },
            ],
          },
          markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(identity.ok, true, JSON.stringify(identity))
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const [ledIdentity] = (
      await inputOf(fixture, (await stageJob(batch, 'led 0603 red', 'research')).attemptId)
    ).manifest.pinned_proposal_ids
    // The lead asks about the Part's identity, and the operator answers.
    const asked = await result(
      session.ask(lead, {
        schema_version: 'bench-intake-question/2',
        subject_id: partId,
        reason: 'The marking is partly worn.',
        fields: ['identity'],
        steps: [
          {
            id: 'freq',
            prompt: 'What frequency is printed?',
            assumption: 'Treating it as 16 MHz.',
            answer: { kind: 'text' },
          },
        ],
      }),
    )
    assert.strictEqual(asked.ok, true, JSON.stringify(asked))
    const answered = await fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: leadAttempt,
      input_sha256: (await inputOf(fixture, leadAttempt)).digest,
      steps: [{ step_id: 'freq', value: { kind: 'text', text: '16.000 MHz' } }],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const facts = await transaction(fixture.runner.pool, (client) =>
      proposalCurrentnessFacts(client, batchId, [String(identity.id), ledIdentity]),
    )
    assert.strictEqual(facts.get(String(identity.id))?.stale, 'answer_received')
    assert.strictEqual(facts.get(ledIdentity)?.stale, null)
    assert.strictEqual(
      await runSessionTurn(batch.deps, research.attemptId, new AbortController().signal),
      'cancelled',
    )
  })

  /** A lot linked to a draft Part, with an identity Research relies on; then another Part choice. */
  async function partChoiceCase(t: Parameters<typeof formedBatch>[0]): Promise<StaleCase> {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const withPart = await edit(fixture, batchId, { kind: 'add_part', label: 'Draft crystal' })
    const partId = withPart.parts.at(-1)!.id
    await edit(fixture, batchId, { kind: 'lot', id: crystal.id, part_subject_id: partId })
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const linked = (await snapshotOf(fixture, batchId)).lots.find((lot) => lot.id === crystal.id)!
    const identity = await result(
      tools(batch).propose(await running(fixture, leadAttempt), {
        proposal: {
          schema_version: 'examine-identity/1',
          subject_id: crystal.id,
          summary: 'A 16 MHz crystal.',
          sources: [note],
          relies_on: {
            fields: ['markings', 'identity'],
            sources: [
              note,
              {
                kind: 'observation_set',
                lot_id: crystal.id,
                version: linked.observation_set_version,
              },
            ],
          },
          markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(identity.ok, true, JSON.stringify(identity))
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    return {
      batch,
      identityId: String(identity.id),
      researchAttempt: research.attemptId,
      // The same draft Part, another choice: the lot's Part link doesn't change.
      change: async () => {
        await edit(fixture, batchId, { kind: 'part', id: partId, choice: { mode: 'unknown' } })
      },
    }
  }

  /** An identified lot whose pinned identity Research relies on; then Examine links another Part. */
  async function relinkCase(t: Parameters<typeof formedBatch>[0]): Promise<StaleCase> {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const led = await batch.lot('led 0603 red')
    const research = await stageJob(batch, 'led 0603 red', 'research')
    const [identityId] = (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids
    return {
      batch,
      identityId,
      researchAttempt: research.attemptId,
      change: async () => {
        const relinked = await result(
          tools(batch).propose_lot(await running(fixture, leadAttempt), {
            base_revision: (await snapshotOf(fixture, batchId)).revision,
            lot_id: led.id,
            observation_ids: led.evidence_observation_ids!,
            part: { label: 'Amber LED' },
          }),
        )
        assert.strictEqual(relinked.ok, true, JSON.stringify(relinked))
      },
    }
  }

  const PART_CHANGES = [
    {
      name: 'choosing another Part for a lot’s draft Part stales its identity',
      arrange: partChoiceCase,
      stale: 'operator_correction',
    },
    {
      name: 'Examine linking an identified lot to another Part stales its identity',
      arrange: relinkCase,
      stale: 'source_superseded',
    },
  ]

  for (const { name, arrange, stale } of PART_CHANGES) {
    test(name, async (t) => changeStales(await arrange(t), stale))
  }
})
