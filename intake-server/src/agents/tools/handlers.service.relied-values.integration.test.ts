import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import { valueRef } from '@invimport/contracts'
import { recordPhotoRelease } from './photo-release.service.ts'
import { evidenceNotes } from '#/capture/context-input.ts'
import { sha256 } from '#/db/authority.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { ledLot } from '#test/support/field-figures.ts'
import { researcher } from '#test/support/relied-values.ts'
import {
  edit,
  result,
  snapshotOf,
  stageJob,
  tools,
  type Result,
} from '#test/support/stage-outputs.ts'
import { running } from '#test/support/stage-sessions.ts'
import { publishFacts } from '#test/support/value-notices.ts'

useSystemClock()

const FACTS = { quantity: '500', packaging: { kind: 'bag', seal: 'opened' } }

async function counted(t: TestContext) {
  const batch = await formedBatch(t, { stageInputs: true })
  const led = await ledLot(batch)
  const factsId = await publishFacts(batch, led, FACTS)
  return { batch, led, factsId, research: await researcher(batch) }
}

const issues = (refused: Result) => (refused.issues ?? []).map(({ path, rule }) => [path, rule])

const proposals = async ({ batch }: Pick<Awaited<ReturnType<typeof counted>>, 'batch'>) =>
  (await batch.fixture.db.pool.query('SELECT 1 FROM processing_proposal')).rowCount

describe('the values a Research output relies on', () => {
  test('a changed value refuses it as stale, and its new reference is accepted', async (t) => {
    const setup = await counted(t)
    const { batch, research } = setup
    await edit(batch.fixture, batch.batchId, {
      kind: 'lot',
      id: research.lot.id,
      quantity: { mode: 'set', value: '480' },
    })
    const before = await proposals(setup)
    const refused = await research.propose(research.output([research.relied('quantity', '500')]))
    assert.strictEqual(refused.error, 'stale')
    assert.strictEqual(
      refused.message,
      "The lot's quantity changed since you read it; read the lot again and cite its current reference. If your brief has no values entry, leave the value out, and quantity out of relies_on.fields.",
    )
    assert.strictEqual(await proposals(setup), before)
    await research.publish([research.relied('quantity', '480')])
  })

  test('each of the four is checked, and a date code nobody gave has a reference too', async (t) => {
    const { research } = await counted(t)
    const current = [
      research.relied('quantity', '500'),
      research.relied('packaging', { kind: 'bag', seal: 'opened' }),
      research.relied('date_code', null),
      research.relied('condition', null),
    ]
    const refused = await research.propose(
      research.output([...current.slice(0, 2), research.relied('date_code', '2318'), current[3]]),
    )
    assert.strictEqual(refused.error, 'stale')
    assert.match(String(refused.message), /^The lot's date code changed/)
    await research.publish(current)
  })

  test('relying on the quantity without naming a value is refused, naming what is missing', async (t) => {
    const { research } = await counted(t)
    const refused = await research.propose(research.output(undefined))
    assert.strictEqual(refused.error, 'validation_failed')
    assert.deepEqual(issues(refused), [['/proposal/relies_on/values', 'value_reliance_required']])
    // One naming only the packaging used says which value it was.
    await research.publish([research.relied('packaging', FACTS.packaging)])
    await research.publish(undefined, ['identity'])
  })

  test('citing the facts record is refused, naming it', async (t) => {
    const { factsId, research } = await counted(t)
    const values = [research.relied('quantity', '500')]
    const output = research.output(values)
    const refused = await research.propose({
      ...output,
      relies_on: {
        ...output.relies_on,
        sources: [...output.relies_on.sources, { kind: 'proposal', proposal_id: factsId }],
      },
    })
    assert.strictEqual(refused.error, 'validation_failed')
    assert.deepEqual(issues(refused), [
      [`/proposal/relies_on/sources/${output.relies_on.sources.length}`, 'facts_cited'],
    ])
    assert.match(String(refused.message), /cite the values you used instead/i)
    await research.publish(values)
  })

  test('another lot’s value is refused', async (t) => {
    const { batch, research } = await counted(t)
    const other = (await batch.lot('16 mhz crystal')).id
    const foreign = { ...research.relied('packaging', null, other), lot_id: other }
    const refused = await research.propose(research.output([foreign]))
    assert.strictEqual(refused.error, 'validation_failed')
    assert.deepEqual(issues(refused), [['/proposal/relies_on/values/0/lot_id', 'not_allowed']])
  })

  test('Examine and an amendment name none', async (t) => {
    const { batch, led, research } = await counted(t)
    const { fixture } = batch
    const session = tools(batch)
    const values = [research.relied('quantity', '500')]
    const at = [['/proposal/relies_on/values', 'not_allowed']]

    const lead = await running(fixture, batch.leadAttempt)
    const facts = (more: object) => ({
      schema_version: 'examine-facts/1',
      subject_id: led.lot.id,
      summary: 'Red LEDs on a reel.',
      sources: [led.note],
      relies_on: { fields: ['quantity'], sources: led.sources, ...more },
      date_code: { value: '2318', confidence: 'high', sources: [led.reading] },
    })
    const examined = await result(session.propose(lead, { proposal: facts({ values }) }))
    assert.deepEqual(issues(examined), at)

    const { sources, relies_on } = research.output(values, ['identity'])
    const amendment = (reliance: object) => ({
      schema_version: 'research-identity/1',
      subject_id: led.lot.id,
      summary: 'No part number found.',
      sources,
      relies_on: reliance,
      resolution: 'unresolved',
      tried: ['Read the note.'],
    })
    const amended = await research.propose(amendment(relies_on))
    assert.deepEqual(issues(amended), at)

    // The controls: the same outputs without values.
    const { values: _values, ...plain } = relies_on
    assert.isTrue((await research.propose(amendment(plain))).ok)
    const again = await running(fixture, batch.leadAttempt)
    assert.isTrue((await result(session.propose(again, { proposal: facts({}) }))).ok)
  })

  test('Images names none', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true, images: true })
    const { fixture } = batch
    const { lot, attemptId } = await stageJob(batch, 'led 0603 red', 'images')
    const imager = await running(fixture, attemptId)
    const snapshot = await snapshotOf(fixture, batch.batchId)
    const observation = snapshot.evidence_observations!.find(
      (item) => item.id === lot.evidence_observation_ids![0],
    )!
    const version = observation.evidence_version_id
    const photo = await fixture.db.pool.query<{
      evidence_id: string
      digest: string
      width: number
      height: number
    }>(
      `SELECT v.evidence_id, encode(v.blob_digest,'hex') AS digest, p.width, p.height
       FROM media_version v JOIN media_preview p ON p.version_id=v.id AND p.page=1 WHERE v.id=$1`,
      [version],
    )
    const { evidence_id, digest, width, height } = photo.rows[0]
    const session = tools(batch)
    const shown = await result(session.fetch_evidence(imager, { evidence_id, version_id: version }))
    assert.isTrue(shown.ok, JSON.stringify(shown))
    await recordPhotoRelease(fixture.runner.pool, attemptId, String(shown.view_seq))
    const crop = (more: object) =>
      result(
        session.propose_images(imager, {
          proposal: {
            schema_version: 'images/1',
            subject_id: lot.id,
            summary: 'The reel.',
            sources: [shown.source],
            relies_on: { fields: ['images'], sources: [shown.source], ...more },
            images: [
              {
                role: 'stock_image',
                recipe: {
                  version: 'bench-intake-view/2',
                  source_version_id: version,
                  source_digest: digest,
                  page: 1,
                  page_width: width,
                  page_height: height,
                  view: {
                    region: { x: 0, y: 0, width, height },
                    quarter_turns: 0,
                    straighten_millidegrees: 0,
                  },
                  light: {
                    white_balance: false,
                    contrast_clip_permille: null,
                    gamma_thousandths: null,
                    sharpen: false,
                  },
                },
              },
            ],
          },
        }),
      )
    const values = [{ lot_id: lot.id, field: 'quantity', ref: valueRef(lot.id, 'quantity', null) }]
    assert.deepEqual(issues(await crop({ values })), [
      ['/proposal/relies_on/values', 'not_allowed'],
    ])
    const plain = await crop({})
    assert.isTrue(plain.ok, JSON.stringify(plain))
  })

  test('an output of an earlier input names none', async (t) => {
    const batch = await formedBatch(t, {})
    const { fixture } = batch
    const { lot, attemptId } = await stageJob(batch, 'led 0603 red', 'research')
    const stored = await fixture.db.pool.query<{ manifest_bytes: Buffer; manifest_digest: Buffer }>(
      `SELECT i.manifest_bytes,i.manifest_digest FROM processing_attempt a
       JOIN processing_input i ON i.id=a.input_id WHERE a.id=$1`,
      [attemptId],
    )
    const { manifest_bytes, manifest_digest } = stored.rows[0]
    const manifest = decodeSessionInput(manifest_bytes, manifest_digest)
    const text = evidenceNotes(manifest.notes, manifest.batch_id)[0]
    const note = {
      kind: 'note',
      note_id: text.id,
      text_sha256: sha256(Buffer.from(text.text, 'utf8')).toString('hex'),
    }
    const propose = async (more: object) =>
      result(
        tools(batch).propose(await running(fixture, attemptId), {
          proposal: {
            schema_version: 'bench-intake-proposal/5',
            subject_id: lot.id,
            summary: 'Red LEDs.',
            sources: [note],
            relies_on: { fields: ['identity'], sources: [note], ...more },
          },
        }),
      )
    const values = [{ lot_id: lot.id, field: 'quantity', ref: valueRef(lot.id, 'quantity', null) }]
    assert.deepEqual(issues(await propose({ values })), [
      ['/proposal/relies_on/values', 'not_allowed'],
    ])
    const plain = await propose({})
    assert.isTrue(plain.ok, JSON.stringify(plain))
  })
})
