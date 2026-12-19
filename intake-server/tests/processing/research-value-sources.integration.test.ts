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
})
