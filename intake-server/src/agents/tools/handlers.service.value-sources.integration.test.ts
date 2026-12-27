import { ownedResources } from '@invimport/test-kit/owned'
import { startSessionToolServer } from './server.ts'
import { assert, test, describe } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { settleMatch, formedBatch } from '#test/support/lot-pipeline.ts'
import { call, running, withClients } from '#test/support/stage-sessions.ts'
import {
  citations,
  inputOf,
  researchOutput,
  stageJob,
  result,
  tools,
} from '#test/support/stage-outputs.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import {
  MPN,
  RES_0144,
  matchFixture,
  operatorLots,
  readMatch,
  stageJobs,
  answer,
  openQuestion,
} from '#test/support/match-lots.ts'
import { labelledLot } from '#test/support/host-releases.ts'
import { linkToLot, patternedPage, seedPages } from '#test/support/question-figures.ts'
import { recordsReader } from '#/records/reader.service.ts'

useSystemClock()
const HOST = 'native-agent/3'

const PAGE = { kind: 'web_page', url: 'https://maker.example/hc49-16mhz.pdf' }
const DATASHEET = { kind: 'web_page', url: 'https://maker.example/hc49-16mhz.pdf' }

const DISTRIBUTOR = { kind: 'web_page', url: 'https://parts.example/hc49-12mhz' }

describe('a host session’s datasheet address', () => {
  test('a host session filling only parameters is told a datasheet address is unavailable', async (t) => {
    const own = ownedResources(t)
    const { fixture, reader } = await matchFixture(
      { after: own },
      {
        ...RES_0144,
        attachments: [{ pk: 4001, model_type: 'part', model_id: 144, comment: 'Datasheet' }],
      },
      'native-agent/3',
    )
    const settings = await fixture.http('/agent-settings')
    await saveAgentSettings(
      fixture.api.pool,
      fixture.config,
      singleProvider({
        expected_revision: (settings.value as { revision: string }).revision,
        selection: { provider: 'claude', authentication: 'api_key', model: 'claude-sonnet-5-5' },
        session_concurrency: 8,
        lots_per_session: { research: 1, images: 1 },
      }),
    )
    const { capture, a } = await operatorLots(fixture, MPN)
    await settleMatch(fixture, reader)
    const question = openQuestion(await readMatch(fixture, capture.batch.id), a.id)!
    const answered = await fixture.http(
      `/batches/${capture.batch.id}/match/questions/${question.id}/answers`,
      answer(question, 'fill_gaps_1'),
    )
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const research = (await stageJobs(fixture, a.id)).find((job) => job.stage === 'research')!
    assert.deepEqual(research.match!.mode, {
      stage: 'research',
      mode: 'gaps',
      fields: ['parameters'],
    })
    const server = await startSessionToolServer({
      pool: fixture.runner.pool,
      writerPool: fixture.writer.pool,
      config: fixture.config,
      statusIntervalMs: 0,
      evidenceDelivery: 'inline',
    })
    own(() => server.close())
    const { manifest } = await inputOf(fixture, research.attemptId)
    const { note } = citations(manifest)
    const token = await running(fixture, research.attemptId)
    await withClients(async (open) => {
      const reply = await call(await open(server.url, token), 'propose', {
        proposal: researchOutput(a.id, manifest, {
          datasheet: { url: 'https://maker.example/r.pdf', pages: [1], sources: [note] },
        }),
      })
      assert.strictEqual(reply.error, 'web_source_unavailable', JSON.stringify(reply))
    })
  })

  describe('sources a host publication may cite', () => {
    test('a host publication carrying a web address is refused, wherever it is', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true, profileId: HOST })
      const { fixture } = batch
      const research = await stageJob(batch, '16 mhz crystal', 'research')
      const { manifest } = await inputOf(fixture, research.attemptId)
      const { note, reliesOn } = citations(manifest)
      const token = await running(fixture, research.attemptId)
      const output = (values: object) => researchOutput(research.lot.id, manifest, values)
      const identity = (values: object) => ({
        schema_version: 'research-identity/1',
        subject_id: research.lot.id,
        summary: 'A 16 MHz HC-49 crystal.',
        sources: [note],
        relies_on: reliesOn,
        resolution: 'resolved',
        ...values,
      })
      const described = (source: object) => ({
        description: { text: 'Quartz crystal, HC-49.', sources: [source], confidence: 'medium' },
      })
      const refused: Record<string, object> = {
        'a listed page a value cites': output({ sources: [note, PAGE], ...described(PAGE) }),
        'an unlisted page a value cites': output(described(PAGE)),
        'a page only in the top-level sources': output({ sources: [note, PAGE] }),
        'a datasheet address': output({
          datasheet: { url: PAGE.url, pages: [1], sources: [note] },
        }),
        'a page behind an identity’s MPN': identity({
          mpn: 'HC49-16M',
          mpn_evidence: { sources: [PAGE], confidence: 'medium' },
        }),
      }
      await withClients(async (open) => {
        const client = await open(batch.deps.toolUrl, token)
        const propose = (await client.listTools()).tools.find((tool) => tool.name === 'propose')!
        assert.notMatch(propose.description!, /web_page|web page/)

        for (const [name, proposal] of Object.entries(refused)) {
          const reply = await call(client, 'propose', { proposal })
          assert.strictEqual(
            reply.error,
            'web_source_unavailable',
            `${name}: ${JSON.stringify(reply)}`,
          )
        }
        // A malformed source or datasheet is answered with nothing the session would be refused for.
        const kinds = 'Use one of: note, media_version.'
        const malformed: Record<string, [object, string]> = {
          'no kind': [output({ sources: [{ url: PAGE.url }] }), kinds],
          'an unknown kind': [output({ sources: [{ ...PAGE, kind: 'web' }] }), kinds],
          'a page without its URL': [output({ sources: [{ kind: 'web_page' }] }), kinds],
          'a value’s source': [output(described({ url: PAGE.url })), kinds],
          'an unknown datasheet field': [
            output({ datasheet: { link: PAGE.url, sources: [note] } }),
            'Use only: version, pages, sources.',
          ],
          'a malformed datasheet address': [
            output({ datasheet: { url: 'maker.example/x.pdf', sources: [note] } }),
            'Leave this field out.',
          ],
        }
        for (const [name, [proposal, offered]] of Object.entries(malformed)) {
          const reply = await call(client, 'propose', { proposal })
          assert.strictEqual(reply.error, 'validation_failed', `${name}: ${JSON.stringify(reply)}`)
          const told = JSON.stringify(reply.issues?.map((issue) => issue.reason))
          assert.include(told, offered, name)
          assert.notMatch(told, /web_page|\burl\b/, name)
        }
        // The address may still be mentioned in a note: text is not a source.
        const kept = await call(client, 'propose', {
          proposal: output({
            ...described(note),
            notes: [{ record: 'part', text: `The maker lists it at ${PAGE.url}.` }],
          }),
        })
        assert.strictEqual(kept.ok, true, JSON.stringify(kept))
      })
    })

    test('a host session may give a PDF of the batch as its datasheet', async (t) => {
      let pdf: Awaited<ReturnType<typeof seedPages>> | undefined
      const batch = await formedBatch(t, {
        stageInputs: true,
        images: true,
        profileId: HOST,
        beforeMatch: async (formed, batchId, store) => {
          pdf = await seedPages(formed, store!, batchId, {
            label: 'Datasheet',
            mediaType: 'application/pdf',
            pages: [await patternedPage(300, 400)],
          })
          const lot = await labelledLot(formed, batchId, '16 mhz crystal')
          await linkToLot(formed, batchId, pdf.evidence, lot.id, 1)
        },
      })
      const { fixture } = batch
      const research = await stageJob(batch, '16 mhz crystal', 'research')
      const { manifest } = await inputOf(fixture, research.attemptId)
      const { note } = citations(manifest)
      await withClients(async (open) => {
        const client = await open(batch.deps.toolUrl, await running(fixture, research.attemptId))
        const fetched = await call(client, 'fetch_evidence', {
          evidence_id: pdf!.evidence,
          version_id: pdf!.version,
        })
        assert.ok(fetched.source, JSON.stringify(fetched))
        const reply = await call(client, 'propose', {
          proposal: researchOutput(research.lot.id, manifest, {
            datasheet: { version: fetched.source, pages: [1], sources: [note] },
          }),
        })
        assert.strictEqual(reply.ok, true, JSON.stringify(reply))
      })
    })

    test('the scripted profile may still cite a listed web page', async (t) => {
      const batch = await formedBatch(t, { stageInputs: true })
      const research = await stageJob(batch, '16 mhz crystal', 'research')
      const { manifest } = await inputOf(batch.fixture, research.attemptId)
      const { note } = citations(manifest)
      await withClients(async (open) => {
        const client = await open(
          batch.deps.toolUrl,
          await running(batch.fixture, research.attemptId),
        )
        const reply = await call(client, 'propose', {
          proposal: researchOutput(research.lot.id, manifest, { sources: [note, PAGE] }),
        })
        assert.strictEqual(reply.ok, true, JSON.stringify(reply))
      })
    })
  })

  // A Research value's own sources: the web pages it may cite, and a level beside a conflict.
  describe('the sources a Research value may cite', () => {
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
      const part = records.records.find(
        (record) => record.key === `part:proposed:${research.lot.id}`,
      )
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
      const part = records.records.find(
        (record) => record.key === `part:proposed:${research.lot.id}`,
      )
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
})
