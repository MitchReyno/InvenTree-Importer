import { useSystemClock } from '#test/support/clocks.ts'
// The revision notices sent to sessions, and how they name what changed.
import { assert, test, describe, type TestContext } from 'vitest'
import { randomUUID } from 'node:crypto'
import { formedBatch, settleClear } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { syntheticQuestion } from '#/agents/session/synthetic-turn.ts'
import { transaction } from '#/db/database.ts'
import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { pendingSessionInbox } from '#/agents/tools/inbox.service.ts'
import { notifyRevision } from '#/processing/currentness.service.ts'
import { stableIdentityOf } from '#/processing/stable-identity.service.ts'
import { queueSessionResume, runSessionTurn } from '#/agents/session/session-runner.service.ts'
import {
  citations,
  edit,
  inputOf,
  researchOutput,
  result,
  revisions,
  snapshotOf,
  stageJob,
  tools,
} from '#test/support/stage-outputs.ts'

useSystemClock()

describe('stage-outputs-revisions', () => {
  test('an operator’s reading correction tells the /7 lead and the lot’s sessions, and stales what relied on it', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadJob, leadAttempt } = batch
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    const { manifest } = await inputOf(fixture, research.attemptId)
    const observationId = research.lot.evidence_observation_ids![0]
    const { note } = citations(manifest)
    const session = tools(batch)
    const researcher = await running(fixture, research.attemptId)
    // Research relies on Examine's identity, which relies on the observation; it doesn't cite the
    // observation itself, so its proposal goes stale through the identity.
    const published = await result(
      session.propose(researcher, {
        proposal: researchOutput(research.lot.id, manifest, {
          description: { text: '16 MHz crystal.', sources: [note], confidence: 'high' },
        }),
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    const proposalId = String(published.id)
    const observation = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === observationId,
    )!
    const corrected = await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: observationId,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: observation.region,
      readings: { markings: ['16.000 MHz ECS'] },
    })

    const reading = {
      kind: 'reading' as const,
      observation_id: observationId,
      reading_from: observation.readings,
      reading_to: { markings: ['16.000 MHz ECS'] },
    }
    const operator = { kind: 'operator' as const, actor_id: fixture.config.actorId }
    const [identityId] = manifest.pinned_proposal_ids
    // Examine's identity relied on the reading too, so it is stale with what was built on it.
    const identityStale = {
      kind: 'proposal' as const,
      proposal_id: identityId,
      proposal_kind: 'examine-identity/2' as const,
      state: 'stale' as const,
      reason: 'operator_correction' as const,
    }
    const [toLead] = await revisions(fixture, leadJob)
    assert.strictEqual(toLead.schema_version, 'bench-intake-revision/2')
    assert.deepEqual(toLead.changes, [reading, identityStale])
    assert.deepEqual(toLead.source, operator)
    assert.strictEqual(toLead.brief_revision, corrected.revision)
    const toResearch = await revisions(fixture, research.jobId)
    assert.strictEqual(toResearch.length, 1, JSON.stringify(toResearch))
    const researchStale = {
      kind: 'proposal' as const,
      proposal_id: proposalId,
      proposal_kind: 'research/1' as const,
      state: 'stale' as const,
      reason: 'operator_correction' as const,
    }
    // Changes name each stale proposal once, sorted by id.
    const sorted = (changes: object[]) =>
      [...changes].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
    assert.deepEqual(sorted(toResearch[0].changes), sorted([reading, identityStale, researchStale]))
    const toImages = await revisions(fixture, images.jobId)
    assert.strictEqual(toImages.length, 1)
    assert.deepEqual(toImages[0].changes, [reading, identityStale])
    const stale = await fixture.db.pool.query<{ reason: string }>(
      'SELECT reason FROM processing_proposal_stale WHERE proposal_id=$1',
      [proposalId],
    )
    assert.strictEqual(stale.rows[0].reason, 'operator_correction')

    // Published after the correction, a proposal relying on the stale identity, or on the reading
    // at its earlier revision, is refused. Even a fresh reading cannot repair the session’s stale identity.
    const onIdentity = await result(
      session.propose(researcher, {
        proposal: researchOutput(research.lot.id, manifest, {
          description: { text: '16 MHz crystal.', sources: [note], confidence: 'high' },
        }),
      }),
    )
    assert.strictEqual(onIdentity.error, 'stale')
    const onReading = (revision: string) =>
      result(
        session.propose(researcher, {
          proposal: researchOutput(research.lot.id, manifest, {
            relies_on: {
              fields: ['identity'],
              sources: [
                note,
                {
                  kind: 'evidence_observation',
                  evidence_observation_id: observationId,
                  revision,
                },
              ],
            },
            description: { text: '16.000 MHz crystal.', sources: [note], confidence: 'high' },
          }),
        }),
      )
    assert.strictEqual((await onReading(observation.revision)).error, 'stale')
    assert.strictEqual((await onReading(corrected.revision)).error, 'stale')

    // The finished lead has an unread item, which the wake sweep resumes it for; resumed, its
    // turn reads and acknowledges it.
    const pending = () =>
      transaction(fixture.runner.pool, (client) =>
        pendingSessionInbox(client, leadJob, leadAttempt),
      )
    assert.strictEqual(await pending(), 1)
    await transaction(fixture.runner.pool, (client) => queueSessionResume(client, leadJob))
    assert.strictEqual(
      await runSessionTurn(batch.deps, leadAttempt, new AbortController().signal),
      'finished',
    )
    assert.strictEqual(await pending(), 0)
  })

  test('a correction on an earlier input tells no session and stales nothing, as before', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId, leadJob } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const observation = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === crystal.evidence_observation_ids![0],
    )!
    await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: observation.id,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: observation.region,
      readings: { markings: ['16.000 MHz ECS'] },
    })
    assert.deepEqual(await revisions(fixture, leadJob), [])
    const stale = await fixture.db.pool.query('SELECT 1 FROM processing_proposal_stale')
    assert.strictEqual(stale.rowCount, 0)
  })

  test('each revision sender names its changes, who made them and the brief revision', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadJob, leadAttempt } = batch
    const session = tools(batch)
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    const led = await stageJob(batch, 'led 0603 red', 'research')
    const [identityId] = (await inputOf(fixture, research.attemptId)).manifest.pinned_proposal_ids
    const operator = { kind: 'operator' as const, actor_id: fixture.config.actorId }

    // An answer: the asker gets the answer; the identity's owner and Images, pinned to it, are told
    // what was answered.
    const researcher = await running(fixture, research.attemptId)
    const asked = await result(
      session.ask(researcher, {
        schema_version: 'bench-intake-question/2',
        subject_id: research.lot.id,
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
    assert(asked.id)
    const { digest } = await inputOf(fixture, research.attemptId)
    // Longer than a short field: an answer that fits the inbox arrives whole.
    const printed = `16.000 MHz ${'ECS-160-20-4X '.repeat(42)}`.trim()
    assert.ok([...printed].length > 512)
    const answered = await fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: research.attemptId,
      input_sha256: digest,
      steps: [{ step_id: 'freq', value: { kind: 'text', text: printed } }],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const answerRevision = (answered.value as { capture_revision: string }).capture_revision
    const fromAnswer = (await revisions(fixture, images.jobId)).at(-1)!
    // The answer as the operator gave it; a text answer changes no Capture field.
    assert.deepEqual(fromAnswer.changes, [
      {
        kind: 'answer',
        question_id: asked.id,
        answer_id: (answered.value as { answer_id: string }).answer_id,
        steps: [{ step_id: 'freq', value: { kind: 'text', text: printed } }],
      },
      {
        kind: 'proposal',
        proposal_id: identityId,
        proposal_kind: 'examine-identity/2',
        state: 'stale',
        reason: 'answer_received',
      },
    ])
    assert.deepEqual(fromAnswer.source, operator)
    assert.strictEqual(fromAnswer.brief_revision, answerRevision)
    assert.strictEqual((await revisions(fixture, leadJob)).at(-1)!.source.kind, 'operator')

    // A republished identity releases a successor that has run: what it published is stale, it is
    // told why, and it is queued again from the new identity.
    const ledInput = (await inputOf(fixture, led.attemptId)).manifest
    const ledResearch = await result(
      session.propose(await running(fixture, led.attemptId), {
        proposal: researchOutput(led.lot.id, ledInput, {
          description: {
            text: 'Red LEDs.',
            sources: [citations(ledInput).note],
            confidence: 'high',
          },
        }),
      }),
    )
    assert.strictEqual(ledResearch.ok, true, JSON.stringify(ledResearch))
    assert(ledResearch.id)
    await fixture.db.pool.query('UPDATE agent_session SET turn_count=1 WHERE attempt_id=$1', [
      led.attemptId,
    ])
    const lead = await running(fixture, leadAttempt)
    const ledLot = (await snapshotOf(fixture, batchId)).lots.find((lot) => lot.id === led.lot.id)!
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const identity = await result(
      session.propose(lead, {
        proposal: {
          schema_version: 'examine-identity/2',
          subject_id: led.lot.id,
          // Long enough that its release notice is cut where a surrogate pair would split.
          summary: `${'a'.repeat(2011)}💡`,
          sources: [note],
          relies_on: {
            fields: ['markings', 'identity'],
            sources: [
              note,
              {
                kind: 'observation_set',
                lot_id: led.lot.id,
                version: ledLot.observation_set_version,
              },
            ],
          },
          markings: [
            { observation_id: led.lot.evidence_observation_ids![0], text: ['LED 0603 red'] },
          ],
          candidates: [
            {
              description: 'Red 0603 LED',
              confidence: 'medium',
              sources: [{ kind: 'note', note_id: note.note_id }],
            },
          ],
        },
      }),
    )
    assert.strictEqual(identity.ok, true, JSON.stringify(identity))
    assert(identity.id)
    const republished = (await revisions(fixture, led.jobId)).at(-1)!
    const [earlierIdentity] = ledInput.pinned_proposal_ids
    assert.deepEqual(republished.changes, [
      {
        kind: 'proposal',
        proposal_id: identity.id,
        proposal_kind: 'examine-identity/2',
        state: 'published',
      },
      {
        kind: 'proposal',
        proposal_id: earlierIdentity,
        proposal_kind: 'examine-identity/2',
        state: 'stale',
        reason: 'source_superseded',
      },
      {
        kind: 'proposal',
        proposal_id: ledResearch.id,
        proposal_kind: 'research/1',
        state: 'stale',
        reason: 'source_superseded',
      },
    ])
    await settleClear(fixture)
    const requeued = await stageJob(batch, 'led 0603 red', 'research')
    assert.strictEqual(requeued.jobId, led.jobId)
    assert.notStrictEqual(requeued.attemptId, led.attemptId)
    const old = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id=$1',
      [led.attemptId],
    )
    assert.strictEqual(old.rows[0].state, 'superseded')
    const requeuedInput = (await inputOf(fixture, requeued.attemptId)).manifest
    assert.deepEqual(requeuedInput.pinned_proposal_ids, [identity.id])
    // The new attempt reads the revision from the lineage's inbox and publishes on the new identity.
    const fresh = await running(fixture, requeued.attemptId)
    const inbox = await result(session.read_inbox(fresh, { after_seq: '0' }))
    assert.ok(
      (inbox.items ?? []).some(
        (item) => item.kind === 'revision' && 'schema_version' in item.payload,
      ),
    )
    const onNew = await result(
      session.propose(fresh, {
        proposal: researchOutput(led.lot.id, requeuedInput, {
          description: {
            text: 'Red 0603 LEDs.',
            sources: [citations(requeuedInput).note],
            confidence: 'high',
          },
        }),
      }),
    )
    assert.strictEqual(onNew.ok, true, JSON.stringify(onNew))
    // The identity it replaced is retired, so it is never the lot's stable identity again, even
    // once the new one goes stale too.
    const stableNow = () =>
      transaction(fixture.runner.pool, (client) => stableIdentityOf(client, batchId, led.lot.id))
    assert.deepEqual(await stableNow(), [identity.id])
    await fixture.db.pool.query(
      "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES($1,'answer_received')",
      [identity.id],
    )
    assert.deepEqual(await stableNow(), [])
    assert.deepEqual(republished.source, {
      kind: 'session',
      stage: 'examine',
      attempt_id: leadAttempt,
    })
    assert.strictEqual(republished.brief_revision, (await snapshotOf(fixture, batchId)).revision)

    // An observation the operator moves out of a lot reaches the lot's running session.
    const moved = await edit(fixture, batchId, {
      kind: 'observation_move',
      observation_id: research.lot.evidence_observation_ids![0],
      lot_id: led.lot.id,
    })
    const fromMove = (await revisions(fixture, research.jobId)).at(-1)!
    assert.deepEqual(fromMove.changes, [
      {
        kind: 'observation',
        observation_id: research.lot.evidence_observation_ids![0],
        lot_from: research.lot.id,
        lot_to: led.lot.id,
      },
    ])
    assert.deepEqual(fromMove.source, operator)
    assert.strictEqual(fromMove.brief_revision, moved.revision)

    // Deleted evidence reaches the lead with the evidence removed, at the capture revision.
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const media = await fixture.db.pool.query<{ revision: string }>(
      'SELECT revision::text FROM media_batch WHERE batch_id=$1',
      [batchId],
    )
    const evidenceId = (await snapshotOf(fixture, batchId)).evidence_observations![0]
    const version = await fixture.db.pool.query<{ evidence_id: string }>(
      'SELECT evidence_id FROM media_version WHERE id=$1',
      [evidenceId.evidence_version_id],
    )
    await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: media.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [version.rows[0].evidence_id] },
    })
    const fromRemoval = (await revisions(fixture, leadJob)).at(-1)!
    assert.deepEqual(fromRemoval.changes[0], {
      kind: 'evidence',
      evidence_id: version.rows[0].evidence_id,
      removed: true,
    })
    assert.deepEqual(fromRemoval.source, operator)
    assert.strictEqual(fromRemoval.brief_revision, (await snapshotOf(fixture, batchId)).revision)
  })

  test('a session on an earlier input keeps getting the earlier revision shape', async (t) => {
    const batch = await formedBatch(t)
    const { fixture, batchId } = batch
    const crystal = await batch.lot('16 mhz crystal')
    const images = (await batch.successors(crystal.id)).find((row) => row.stage === 'images')!
    await edit(fixture, batchId, {
      kind: 'lot',
      id: crystal.id,
      quantity: { mode: 'set', value: '3' },
    })
    // Images is pinned to the crystal's identity, which relies on no quantity: nothing to tell.
    assert.deepEqual(await revisions(fixture, images.job_id), [])
    await edit(fixture, batchId, { kind: 'lot', id: crystal.id, part_subject_id: null })
    const told = await revisions(fixture, images.job_id)
    assert.strictEqual(told.length, 1)
    assert.deepEqual(Object.keys(told[0]).sort(), ['fields', 'reason'])
  })

  test('a revision too long for the inbox names what changed and points to the brief', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadJob } = batch
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const observation = (await snapshotOf(fixture, batchId)).evidence_observations!.find(
      (item) => item.id === research.lot.evidence_observation_ids![0],
    )!
    // The longest readings a correction may hold: 32 markings of 256 four-byte characters.
    const long = {
      markings: Array.from({ length: 32 }, (_, index) => `${index % 10}${'𝄞'.repeat(255)}`),
    }
    const corrected = await edit(fixture, batchId, {
      kind: 'observation',
      observation_id: observation.id,
      evidence_version_id: observation.evidence_version_id,
      page: observation.page,
      region: observation.region,
      readings: long,
    })
    const [toLead] = await revisions(fixture, leadJob)
    assert.strictEqual(toLead.values_in_brief, true)
    assert.deepEqual(toLead.changes[0], {
      kind: 'reading_in_brief',
      observation_id: observation.id,
      revision: corrected.revision,
    })
    assert.deepEqual(toLead.source, { kind: 'operator', actor_id: fixture.config.actorId })
    assert.strictEqual(toLead.brief_revision, corrected.revision)

    // Removed before the lead reads it, the correction is given as the evidence's removal.
    await grantMedia(fixture.db.pool, fixture.api.name, 'api')
    const media = await fixture.db.pool.query<{ revision: string; evidence_id: string }>(
      `SELECT b.revision::text, v.evidence_id FROM media_batch b
     JOIN media_version v ON v.batch_id=b.batch_id WHERE b.batch_id=$1 AND v.id=$2`,
      [batchId, observation.evidence_version_id],
    )
    await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
      expected_revision: media.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [media.rows[0].evidence_id] },
    })
    const read = await result(
      tools(batch).read_inbox(await running(fixture, batch.leadAttempt), { after_seq: '0' }),
    )
    const given = JSON.stringify(read.items)
    assert.ok(!given.includes('reading_in_brief'), given)
  })

  test('an answer too long to carry names the answer, which a later brief still holds', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    const researcher = await running(fixture, research.attemptId)
    const session = tools(batch)
    const asked = await result(
      session.ask(researcher, {
        schema_version: 'bench-intake-question/2',
        subject_id: research.lot.id,
        reason: 'The label is hard to read.',
        fields: ['markings', 'identity', 'research', 'images'],
        steps: ['front', 'back', 'side', 'base'].map((id) => ({
          id,
          prompt: `${id}?`,
          assumption: 'Using the reading.',
          answer: { kind: 'text' as const },
        })),
      }),
    )
    assert.strictEqual(asked.ok, true, JSON.stringify(asked))
    assert(asked.id)
    // The answer the asker is given must fit the inbox itself, so its last step is cut until it
    // just does; the revision's own fields and stale proposals then take it past the bound.
    const answerSteps = (last: number) =>
      ['front', 'back', 'side', 'base'].map((step_id, index) => ({
        step_id,
        value: { kind: 'text' as const, text: '𝄞'.repeat(index === 3 ? last : 2048) },
      }))
    const storedSize = async (last: number) =>
      (
        await fixture.db.pool.query<{ bytes: number }>(
          'SELECT octet_length($1::jsonb::text)::int AS bytes',
          [
            JSON.stringify({
              question_id: asked.id,
              answer_id: randomUUID(),
              steps: answerSteps(last),
            }),
          ],
        )
      ).rows[0].bytes
    // The answer's note, each step's prompt and text on a line, keeps within 8,192 characters.
    let last = 1990
    while ((await storedSize(last)) > 32_768 - 16) {
      last -= 8
    }
    const { digest } = await inputOf(fixture, research.attemptId)
    const answered = await fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: research.attemptId,
      input_sha256: digest,
      steps: answerSteps(last),
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const receipt = answered.value as { answer_id: string; capture_revision: string }
    const toImages = (await revisions(fixture, images.jobId)).at(-1)!
    assert.strictEqual(toImages.values_in_brief, true)
    assert.deepEqual(toImages.changes[0], {
      kind: 'answer_in_brief',
      question_id: asked.id,
      answer_id: receipt.answer_id,
    })
    // A text answer changed no Capture field, so the answer is the only change besides the stale.
    assert.strictEqual(
      toImages.changes.filter((change) => change.kind === 'field' || change.kind === 'answer')
        .length,
      0,
    )
    assert.strictEqual(toImages.brief_revision, receipt.capture_revision)
    // After another edit the session's current brief still holds the whole answer.
    await edit(fixture, batchId, { kind: 'lot', id: research.lot.id, label: 'Crystal, relabelled' })
    const brief = await result(
      session.read_lot(await running(fixture, images.attemptId), { lot_id: research.lot.id }),
    )
    const entries = [...(brief.brief?.entries ?? [])]
    let token = brief.brief?.next_page_token
    while (token) {
      const page = await result(
        session.read_lot(await running(fixture, images.attemptId), {
          lot_id: research.lot.id,
          page_token: token,
        }),
      )
      entries.push(...(page.brief?.entries ?? []))
      token = page.brief?.next_page_token
    }
    const answer = entries.find(
      (entry) => entry.kind === 'answer' && entry.answer_id === receipt.answer_id,
    )
    assert.ok(answer && answer.kind === 'answer')
    assert.strictEqual(answer.steps[3].value, '𝄞'.repeat(last))
  })

  test('a revision with more changes than one item holds arrives whole, in ordered parts', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture } = batch
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const ids = Array.from({ length: 150 }, () => randomUUID())
    await transaction(fixture.runner.pool, (client) =>
      notifyRevision(
        client,
        research.jobId,
        'bulk',
        {
          fields: ['identity'],
          reason: 'The operator deleted evidence this lot used.',
          changes: ids.map((id) => ({
            kind: 'evidence' as const,
            evidence_id: id,
            removed: true as const,
          })),
        },
        { origin: { by: 'operator' }, briefRevision: '9' },
      ),
    )
    // An answer left to the brief keeps its short field change inline, with both values.
    await transaction(fixture.runner.pool, (client) =>
      notifyRevision(
        client,
        research.jobId,
        'long-answer',
        {
          fields: ['quantity', 'identity'],
          reason: 'A question was answered.',
          changes: [
            {
              kind: 'answer',
              question_id: randomUUID(),
              answer_id: randomUUID(),
              steps: [1, 2, 3, 4].map((step) => ({
                step_id: `s${step}`,
                value: { kind: 'text' as const, text: '𝄞'.repeat(2048) },
              })),
            },
            { kind: 'field', subject_id: research.lot.id, field: 'quantity', from: '7', to: '12' },
          ],
        },
        { origin: { by: 'operator' }, briefRevision: '9' },
      ),
    )
    const offloaded = (await revisions(fixture, research.jobId)).at(-1)!
    assert.strictEqual(offloaded.values_in_brief, true)
    assert.deepEqual(
      offloaded.changes.map((change) => change.kind),
      ['answer_in_brief', 'field'],
    )
    assert.deepEqual(offloaded.changes[1], {
      kind: 'field',
      subject_id: research.lot.id,
      field: 'quantity',
      from: '7',
      to: '12',
    })
    const parts = (await revisions(fixture, research.jobId)).filter((item) => item.part)
    assert.deepEqual(
      parts.map((part) => part.part),
      [
        { index: 1, count: 2 },
        { index: 2, count: 2 },
      ],
    )
    assert.deepEqual(
      parts.flatMap((part) =>
        part.changes.map((change) => change.kind === 'evidence' && change.evidence_id),
      ),
      ids,
    )
  })

  /** The lead's facts count a crystal; Research asks its quantity and is answered in words. */
  async function answeredInWords(t: TestContext, counted?: string) {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId, leadAttempt, leadJob } = batch
    const session = tools(batch)
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const { note } = citations((await inputOf(fixture, leadAttempt)).manifest)
    const relied = await result(
      session.propose(await running(fixture, leadAttempt), {
        proposal: {
          schema_version: 'examine-facts/1',
          subject_id: research.lot.id,
          summary: 'A crystal.',
          sources: [note],
          relies_on: {
            fields: ['quantity'],
            sources: [
              note,
              {
                kind: 'observation_set',
                lot_id: research.lot.id,
                version: research.lot.observation_set_version,
              },
            ],
          },
          quantity: {
            value: '7',
            basis: 'Counted on the tray.',
            confidence: 'medium',
            sources: [{ kind: 'note', note_id: note.note_id }],
          },
        },
      }),
    )
    assert.strictEqual(relied.ok, true, JSON.stringify(relied))
    const question = syntheticQuestion(research.lot.id)
    const asked = await result(session.ask(await running(fixture, research.attemptId), question))
    assert(typeof asked.id === 'string')
    // The operator counts it while the question is open.
    if (counted) {
      await edit(fixture, batchId, {
        kind: 'lot',
        id: research.lot.id,
        quantity: { mode: 'set', value: counted },
      })
    }
    const { digest } = await inputOf(fixture, research.attemptId)
    const answered = await fixture.http(`/batches/${batchId}/questions/${asked.id}/answers`, {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: (await snapshotOf(fixture, batchId)).revision,
      attempt_id: research.attemptId,
      input_sha256: digest,
      steps: [
        { step_id: 'left', value: { kind: 'text', text: 'About a dozen' } },
        { step_id: 'packing', value: { kind: 'choice', other: 'In a tube' } },
      ],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    return { questionId: asked.id, answered, told: await revisions(fixture, leadJob) }
  }

  test('a quantity answered in words reaches relying sessions as the answer, with no quantity change', async (t) => {
    const { questionId, answered, told: notices } = await answeredInWords(t)
    const told = notices.at(-1)!
    assert.deepEqual(
      told.changes.filter((change) => change.kind !== 'proposal'),
      [
        {
          kind: 'answer',
          question_id: questionId,
          answer_id: (answered.value as { answer_id: string }).answer_id,
          steps: [
            { step_id: 'left', value: { kind: 'text', text: 'About a dozen' } },
            { step_id: 'packing', value: { kind: 'choice', other: 'In a tube' } },
          ],
        },
      ],
    )
  })

  test('a quantity answered in words leaves the lead’s facts current while the operator’s quantity stands', async (t) => {
    const { told } = await answeredInWords(t, '9')
    // It hears only that its own quantity was replaced, and nothing goes stale.
    assert.deepEqual(
      told.flatMap((item) => item.changes.map((change) => change.kind)),
      ['override'],
    )
  })
})
