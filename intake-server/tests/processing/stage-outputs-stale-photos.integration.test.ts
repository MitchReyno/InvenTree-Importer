import { useSystemClock } from '#test/support/clocks.ts'
// Photo removals and note changes, and the identities they make stale.
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import {
  formedBatch,
  photoWithNote,
  type Fixture,
  settleClear,
} from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { transaction } from '#/db/database.ts'
import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { proposalCurrentnessFacts } from '#/processing/read.service.ts'
import { sha256 } from '#/db/authority.ts'
import { triggerExamine } from '#/processing/examine-trigger.service.ts'
import { queueSessionResume, runSessionTurn } from '#/agents/session/session-runner.service.ts'
import {
  changeStales,
  citations,
  inputOf,
  result,
  snapshotOf,
  stageJob,
  tools,
  type StaleCase,
} from '#test/support/stage-outputs.ts'

useSystemClock()

describe('stage-outputs-stale-photos', () => {
  test('deleting the photo an identity’s markings were read from stales it and refuses it again', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const session = tools(batch)
    const lead = await running(fixture, leadAttempt)
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    // Cited and relied on by its note only; only its markings name the photo's observation.
    const identity = {
      proposal: {
        schema_version: 'examine-identity/2',
        subject_id: crystal.id,
        summary: 'A crystal.',
        sources: [note],
        relies_on: { fields: ['markings'], sources: [note] },
        markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
        candidates: [],
      },
    }
    const published = await result(session.propose(lead, identity))
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const media = await fixture.db.pool.query<{ revision: string; evidence_id: string }>(
      `SELECT b.revision::text, v.evidence_id FROM media_batch b
     JOIN capture_evidence_observation o ON o.batch_id=b.batch_id
     JOIN media_version v ON v.id=o.evidence_version_id
     WHERE b.batch_id=$1 AND o.id=$2`,
      [batchId, crystal.evidence_observation_ids![0]],
    )
    await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: media.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [media.rows[0].evidence_id] },
    })
    const stale = await fixture.db.pool.query<{ reason: string }>(
      'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
      [published.id],
    )
    assert.strictEqual(stale.rows[0]?.reason, 'evidence_removed')
    const again = await result(session.propose(await running(fixture, leadAttempt), identity))
    assert.strictEqual(again.ok, false)
  })

  test('removing a photo of a member no identity cites still stales the identity of its lot', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps, batchId, leadJob, leadAttempt } = batch
    // A later photo of the same reel joins the LED lot, so it has two observations.
    await photoWithNote(fixture, batchId, 'Reel', 'LED 0603 red')
    await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, leadJob))
    assert.strictEqual(
      await runSessionTurn(deps, leadAttempt, new AbortController().signal),
      'finished',
    )
    const led = await batch.lot('led 0603 red')
    const [first, second] = led.evidence_observation_ids!
    const session = tools(batch)
    const lead = await running(fixture, leadAttempt)
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    // An identity citing the lot's set, marking and citing only the first observation.
    const identity = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.id,
          summary: 'Red 0603 LEDs.',
          sources: [note],
          relies_on: {
            fields: ['markings', 'identity'],
            sources: [
              note,
              { kind: 'observation_set', lot_id: led.id, version: led.observation_set_version },
            ],
          },
          markings: [{ observation_id: first, text: ['LED 0603 red'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(identity.ok, true, JSON.stringify(identity))
    await settleClear(fixture)
    const research = await stageJob(batch, 'led 0603 red', 'research')
    assert.deepEqual((await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids, [
      identity.id,
    ])
    const reelVersion = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === second,
    )!.evidence_version_id
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const media = await fixture.db.pool.query<{ revision: string; evidence_id: string }>(
      `SELECT b.revision::text, v.evidence_id FROM media_batch b
     JOIN media_version v ON v.batch_id=b.batch_id WHERE b.batch_id=$1 AND v.id=$2`,
      [batchId, reelVersion],
    )
    await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: media.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [media.rows[0].evidence_id] },
    })
    const stale = await fixture.db.pool.query<{ reason: string }>(
      'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
      [identity.id],
    )
    assert.strictEqual(stale.rows[0]?.reason, 'evidence_removed')
    const facts = await transaction(fixture.runner.pool, (client) =>
      proposalCurrentnessFacts(client, batchId, [String(identity.id)]),
    )
    assert.strictEqual(facts.get(String(identity.id))?.stale, 'evidence_removed')
    assert.strictEqual(
      await runSessionTurn(deps, research.attemptId, new AbortController().signal),
      'cancelled',
    )
  })

  test('removing a member’s photo stales an identity citing that lot’s set from another lot', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, deps, batchId, leadJob, leadAttempt } = batch
    // The LED lot gets a second observation on a photo of its own.
    await photoWithNote(fixture, batchId, 'Reel', 'LED 0603 red')
    await triggerExamine(fixture.writer.pool, fixture.config, {
      quietMs: 0,
    })
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, leadJob))
    assert.strictEqual(
      await runSessionTurn(deps, leadAttempt, new AbortController().signal),
      'finished',
    )
    const led = await batch.lot('led 0603 red')
    const crystal = await batch.lot('16 mhz crystal')
    const second = led.evidence_observation_ids![1]
    const session = tools(batch)
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const beside = await result(
      session.propose(await running(fixture, leadAttempt), {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: crystal.id,
          summary: 'A crystal, beside the LED reel.',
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
      }),
    )
    assert.strictEqual(beside.ok, true, JSON.stringify(beside))
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const reelVersion = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === second,
    )!.evidence_version_id
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const media = await fixture.db.pool.query<{ revision: string; evidence_id: string }>(
      `SELECT b.revision::text, v.evidence_id FROM media_batch b
     JOIN media_version v ON v.batch_id=b.batch_id WHERE b.batch_id=$1 AND v.id=$2`,
      [batchId, reelVersion],
    )
    await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: media.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [media.rows[0].evidence_id] },
    })
    const facts = await transaction(fixture.runner.pool, (client) =>
      proposalCurrentnessFacts(client, batchId, [String(beside.id)]),
    )
    assert.notStrictEqual(facts.get(String(beside.id))?.stale, null)
    assert.strictEqual(
      await runSessionTurn(deps, research.attemptId, new AbortController().signal),
      'cancelled',
    )
  })

  test('each lot’s identity cites its own photo’s note, so replacing one stales only that lot', async (t) => {
    const batch = await formedBatch(t, {
      stageInputs: true,
      beforeExamine: async (fixture, batchId) => {
        await photoWithNote(fixture, batchId, 'Bag', '10k resistor')
      },
    })
    const { fixture, batchId } = batch
    const resistor = await stageJob(batch, '10k resistor', 'research')
    const crystal = await stageJob(batch, '16 mhz crystal', 'research')
    const [resistorIdentity] = (await inputOf(fixture, resistor.attemptId)).manifest
      .pinned_proposal_ids
    const [crystalIdentity] = (await inputOf(fixture, crystal.attemptId)).manifest
      .pinned_proposal_ids
    const bag = await fixture.db.pool.query<{ evidence_id: string; revision: string }>(
      `SELECT e.id AS evidence_id, b.revision::text FROM media_evidence e
     JOIN media_batch b ON b.batch_id=e.batch_id WHERE e.batch_id=$1 AND e.label='Bag'`,
      [batchId],
    )
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: bag.rows[0].revision,
      change: { kind: 'evidence_note', evidence_id: bag.rows[0].evidence_id, text: '12k resistor' },
    })
    const facts = await transaction(fixture.runner.pool, (client) =>
      proposalCurrentnessFacts(client, batchId, [resistorIdentity, crystalIdentity]),
    )
    assert.notStrictEqual(facts.get(resistorIdentity)?.stale, null)
    assert.strictEqual(facts.get(crystalIdentity)?.stale, null)
    assert.strictEqual(
      await runSessionTurn(batch.deps, resistor.attemptId, new AbortController().signal),
      'cancelled',
    )
  })

  async function mediaRevision(fixture: Fixture, batchId: string) {
    const media = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM media_batch WHERE batch_id=$1',
      [batchId],
    )
    return media.rows[0].revision
  }

  /** The photo note the identity Research pins relies on, with its text replaced. */
  async function photoNoteCase(t: Parameters<typeof formedBatch>[0]): Promise<StaleCase> {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const [identityId] = (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids
    const evidence = await fixture.db.pool.query<{ evidence_id: string }>(
      `SELECT n.evidence_id FROM processing_proposal p
     CROSS JOIN LATERAL jsonb_array_elements(p.relies_on->'sources') src
     JOIN media_evidence_note n ON n.id=(src->>'note_id')::uuid
     WHERE p.id=$1 AND src->>'kind'='note'`,
      [identityId],
    )
    assert.strictEqual(evidence.rowCount, 1)
    return {
      batch,
      identityId,
      researchAttempt: research.attemptId,
      change: async () => {
        await grantMedia(fixture.db.pool, fixture.api.name, 'api')
        await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
          expected_revision: await mediaRevision(fixture, batchId),
          change: {
            kind: 'evidence_note',
            evidence_id: evidence.rows[0].evidence_id,
            text: '16 MHz crystal, no: 18 MHz',
          },
        })
      },
    }
  }

  /** An identity relying on a group note, the note then changed by `change`. */
  async function groupNoteCase(
    t: Parameters<typeof formedBatch>[0],
    change: (fixture: Fixture, batchId: string, groupId: string) => Promise<void>,
  ): Promise<StaleCase> {
    let instructionId = ''
    let groupId = ''
    const batch = await formedBatch(t, {
      stageInputs: true,
      // The tray photo sits in a group with a note before the lead seals its brief.
      beforeExamine: async (fixture, batchId) => {
        await grantMedia(fixture.db.pool, fixture.api.name, 'api')
        const grouped = await editMedia(fixture.db.pool, fixture.config, batchId, randomUUID(), {
          expected_revision: await mediaRevision(fixture, batchId),
          change: { kind: 'group', label: 'Tray' },
        })
        groupId = (grouped as { groups: { id: string }[] }).groups[0].id
        const evidence = await fixture.db.pool.query<{ id: string }>(
          'SELECT id FROM media_evidence WHERE batch_id=$1',
          [batchId],
        )
        await editMedia(fixture.db.pool, fixture.config, batchId, randomUUID(), {
          expected_revision: await mediaRevision(fixture, batchId),
          change: {
            kind: 'move_many',
            evidence_ids: evidence.rows.map((row) => row.id),
            group_id: groupId,
          },
        })
        instructionId = randomUUID()
        await fixture.db.pool.query(
          'INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id) VALUES($1,$2,$3,1,$4,$5)',
          [instructionId, batchId, groupId, 'Crystals are 16 MHz', fixture.identity.actor],
        )
      },
    })
    const { fixture, batchId, leadAttempt } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const groupNote = {
      kind: 'note',
      note_id: instructionId,
      text_sha256: sha256(Buffer.from('Crystals are 16 MHz', 'utf8')).toString('hex'),
    }
    const published = await result(
      tools(batch).propose(await running(fixture, leadAttempt), {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: crystal.id,
          summary: 'A 16 MHz crystal, per the group note.',
          sources: [groupNote],
          relies_on: {
            fields: ['markings', 'identity'],
            sources: [
              groupNote,
              {
                kind: 'observation_set',
                lot_id: crystal.id,
                version: crystal.observation_set_version,
              },
            ],
          },
          markings: [{ observation_id: crystal.evidence_observation_ids![0], text: ['16 MHz'] }],
          candidates: [],
        },
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    return {
      batch,
      identityId: String(published.id),
      researchAttempt: research.attemptId,
      change: () => change(fixture, batchId, groupId),
    }
  }

  /** An identity citing the photo note only in its sources, the note's text then replaced. */
  async function sourceNoteCase(t: Parameters<typeof formedBatch>[0]): Promise<StaleCase> {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const pinnedNote = await fixture.db.pool.query<{ note_id: string; evidence_id: string }>(
      `SELECT n.id AS note_id, n.evidence_id FROM processing_proposal p
     CROSS JOIN LATERAL jsonb_array_elements(p.relies_on->'sources') src
     JOIN media_evidence_note n ON n.id=(src->>'note_id')::uuid
     WHERE p.id=$1 AND src->>'kind'='note'`,
      [
        (await inputOf(fixture, (await stageJob(batch, '16 mhz crystal', 'research')).attemptId))
          .manifest.pinned_proposal_ids[0],
      ],
    )
    const text = await fixture.db.pool.query<{ text: string }>(
      'SELECT text FROM media_evidence_note WHERE id=$1',
      [pinnedNote.rows[0].note_id],
    )
    const note = {
      kind: 'note',
      note_id: pinnedNote.rows[0].note_id,
      text_sha256: sha256(Buffer.from(text.rows[0].text, 'utf8')).toString('hex'),
    }
    // The candidate names the observation it rests on; the note stays only in the sources.
    const observationId = crystal.evidence_observation_ids![0]
    const observation = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM capture_evidence_observation WHERE id=$1',
      [observationId],
    )
    const published = await result(
      tools(batch).propose(await running(fixture, leadAttempt), {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: crystal.id,
          summary: 'A 16 MHz crystal, per its note.',
          sources: [note],
          relies_on: {
            fields: ['markings', 'identity'],
            sources: [
              {
                kind: 'observation_set',
                lot_id: crystal.id,
                version: crystal.observation_set_version,
              },
              {
                kind: 'evidence_observation',
                evidence_observation_id: observationId,
                revision: observation.rows[0].revision,
              },
            ],
          },
          markings: [{ observation_id: observationId, text: ['16 MHz'] }],
          candidates: [
            {
              description: '16 MHz crystal',
              confidence: 'high',
              reason: 'Per the note.',
              sources: [{ kind: 'evidence_observation', evidence_observation_id: observationId }],
            },
          ],
        },
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    return {
      batch,
      identityId: String(published.id),
      researchAttempt: research.attemptId,
      change: async () => {
        await grantMedia(fixture.db.pool, fixture.api.name, 'api')
        await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
          expected_revision: await mediaRevision(fixture, batchId),
          change: {
            kind: 'evidence_note',
            evidence_id: pinnedNote.rows[0].evidence_id,
            text: '18 MHz crystal',
          },
        })
      },
    }
  }

  const NOTE_CHANGES: {
    name: string
    arrange: (t: Parameters<typeof formedBatch>[0]) => Promise<StaleCase>
    stale: string
  }[] = [
    {
      name: 'replacing a photo’s note an identity relies on stales it',
      arrange: photoNoteCase,
      stale: 'source_superseded',
    },
    {
      name: 'replacing a group note an identity relies on stales it',
      arrange: (t) =>
        groupNoteCase(t, async (fixture, batchId, groupId) => {
          await fixture.db.pool.query(
            'INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id) VALUES($1,$2,$3,2,$4,$5)',
            [randomUUID(), batchId, groupId, 'Crystals are 18 MHz', fixture.identity.actor],
          )
        }),
      stale: 'source_superseded',
    },
    {
      name: 'ungrouping the photos of a group note an identity relies on stales it',
      arrange: (t) =>
        groupNoteCase(t, async (fixture, batchId, groupId) => {
          await editMedia(fixture.db.pool, fixture.config, batchId, randomUUID(), {
            expected_revision: await mediaRevision(fixture, batchId),
            change: { kind: 'ungroup', group_id: groupId },
          })
        }),
      stale: 'source_superseded',
    },
    {
      name: 'a note an identity cites only in its sources, once replaced, stales it',
      arrange: sourceNoteCase,
      stale: 'source_superseded',
    },
  ]

  for (const { name, arrange, stale } of NOTE_CHANGES) {
    test(name, async (t) => changeStales(await arrange(t), stale))
  }
})
