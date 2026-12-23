import { useSystemClock } from '#test/support/clocks.ts'
// A Research value's own sources: the web pages it may cite, and a level beside a conflict.
import { assert, test, describe } from 'vitest'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running } from '#test/support/stage-sessions.ts'
import { recordsReader } from '#/records/reader.service.ts'
import {
  citations,
  inputOf,
  researchOutput,
  result,
  stageJob,
  tools,
} from '#test/support/stage-outputs.ts'

useSystemClock()

const DATASHEET = { kind: 'web_page', url: 'https://maker.example/hc49-16mhz.pdf' }
const DISTRIBUTOR = { kind: 'web_page', url: 'https://parts.example/hc49-12mhz' }

describe('research-value-sources', () => {
  test('a value may cite a web page the proposal lists, and is refused citing one it does not', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture } = batch
    const session = tools(batch)
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const { manifest } = await inputOf(fixture, research.attemptId)
    const { note } = citations(manifest)
    const researcher = await running(fixture, research.attemptId)
    const output = (sources: object[], description: object) => ({
      proposal: researchOutput(research.lot.id, manifest, {
        sources: [note, ...sources],
        category: {
          choice: 'proposed_new',
          name: 'Crystals',
          reason: 'No observed category matches.',
          sources: [note],
          confidence: 'medium',
        },
        name: { text: '16 MHz crystal', sources: [DATASHEET], confidence: 'high' },
        description,
      }),
    })
    const unlisted = await result(
      session.propose(
        researcher,
        output([DATASHEET], {
          text: 'Quartz crystal, HC-49.',
          sources: [DISTRIBUTOR],
          confidence: 'medium',
        }),
      ),
    )
    assert.strictEqual(unlisted.error, 'validation_failed', JSON.stringify(unlisted))
    assert.deepEqual(
      (unlisted.issues ?? []).map((issue) => issue.path),
      ['/proposal/description/sources/0'],
    )

    // Sure of a value whose sources disagree: accepted, High, and reported as conflicting.
    const conflicting = await result(
      session.propose(
        researcher,
        output([DATASHEET, DISTRIBUTOR], {
          text: '16 MHz quartz crystal, HC-49.',
          sources: [DATASHEET],
          confidence: 'high',
          alternatives: [
            {
              value: '12 MHz quartz crystal, HC-49.',
              sources: [DISTRIBUTOR],
              confidence: 'medium',
            },
          ],
        }),
      ),
    )
    assert.strictEqual(conflicting.ok, true, JSON.stringify(conflicting))

    const records = await recordsReader(
      fixture.api.pool,
      {
        actorId: fixture.config.actorId,
        targetId: fixture.config.targetId,
        targetContextId: fixture.config.targetContextId,
      },
      fixture.config,
      false,
    )(batch.batchId)
    const part = records.records.find((record) => record.key === `part:proposed:${research.lot.id}`)
    assert.ok(part, JSON.stringify(records.records.map((record) => record.key)))
    const description = part.proposed_values?.find((value) => value.field === 'description')
    assert.ok(description, JSON.stringify(part.proposed_values))
    assert.strictEqual(description.confidence, 'high')
    assert.strictEqual(description.sources?.conflict, true)
    assert.deepEqual(
      description.sources?.others.map((other) => other.value),
      ['12 MHz quartz crystal, HC-49.'],
    )
    // Reported by the agent: the page is named as it gave it.
    assert.deepEqual(description.sources?.entries, [{ kind: 'web_page', url: DATASHEET.url }])
  })

  test('a value’s source kind must be one its own sources can be, and is refused otherwise', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture } = batch
    const session = tools(batch)
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const { manifest } = await inputOf(fixture, research.attemptId)
    const { note } = citations(manifest)
    const researcher = await running(fixture, research.attemptId)
    const named = (source_kind: string, source: object) =>
      result(
        session.propose(researcher, {
          proposal: researchOutput(research.lot.id, manifest, {
            sources: [note, DATASHEET],
            name: { text: 'HC49-16M', sources: [source], confidence: 'high', source_kind },
          }),
        }),
      )

    for (const refused of [
      await named('label', DATASHEET),
      await named('manufacturer_page', note),
      await named('datasheet', note),
    ]) {
      assert.strictEqual(refused.error, 'validation_failed', JSON.stringify(refused))
      assert.deepEqual(
        (refused.issues ?? []).map((issue) => issue.path),
        ['/proposal/name/source_kind'],
      )
    }

    const accepted = await named('manufacturer_page', DATASHEET)
    assert.strictEqual(accepted.ok, true, JSON.stringify(accepted))
    const records = await recordsReader(
      fixture.api.pool,
      {
        actorId: fixture.config.actorId,
        targetId: fixture.config.targetId,
        targetContextId: fixture.config.targetContextId,
      },
      fixture.config,
      false,
    )(batch.batchId)
    const part = records.records.find((record) => record.key === `part:proposed:${research.lot.id}`)
    const name = part?.proposed_values?.find((value) => value.field === 'name')
    assert.strictEqual(name?.source_kind, 'manufacturer_page')
    assert.deepEqual(name?.sources?.entries, [{ kind: 'web_page', url: DATASHEET.url }])
  })

  test('an identity amendment’s alias may cite a listed web page, and not an unlisted one', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture } = batch
    const session = tools(batch)
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const { manifest } = await inputOf(fixture, research.attemptId)
    const { note, reliesOn } = citations(manifest)
    const researcher = await running(fixture, research.attemptId)
    const amendment = (sources: object[]) => ({
      proposal: {
        schema_version: 'research-identity/1',
        subject_id: research.lot.id,
        summary: 'A 16 MHz HC-49 crystal.',
        sources: [note, ...sources],
        relies_on: reliesOn,
        resolution: 'resolved',
        aliases: [
          {
            value: 'HC49-16M',
            kind: 'distributor_code',
            sources: [DISTRIBUTOR],
            confidence: 'medium',
          },
        ],
      },
    })

    const unlisted = await result(session.propose(researcher, amendment([])))
    assert.strictEqual(unlisted.error, 'validation_failed', JSON.stringify(unlisted))
    assert.deepEqual(
      (unlisted.issues ?? []).map((issue) => issue.path),
      ['/proposal/aliases/0/sources/0'],
    )
    const listed = await result(session.propose(researcher, amendment([DISTRIBUTOR])))
    assert.strictEqual(listed.ok, true, JSON.stringify(listed))
  })
})
