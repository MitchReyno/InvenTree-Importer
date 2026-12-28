import { useSystemClock } from '#test/support/clocks.ts'
import { assert, describe, test, type TestContext } from 'vitest'
import { valueRef, type BatchMatchDto } from '@invimport/contracts'
import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { applyPendingIdentityWork } from '#/processing/match/identity-work.service.ts'
import { randomUUID } from 'node:crypto'
import { catalogue, ledLot, observeMaker } from '#test/support/field-figures.ts'
import { formedBatch, settleMatch } from '#test/support/lot-pipeline.ts'
import { fakeMatchReader } from '#test/support/match-reader.ts'
import { citations, edit, inputOf, result, snapshotOf, tools } from '#test/support/stage-outputs.ts'
import { running } from '#test/support/stage-sessions.ts'
import { publishIdentity, toldValues } from '#test/support/value-notices.ts'

useSystemClock()

const MPN = '1N4148W-7-F'
const REEL = `Reel TK-1N4148 MPN=${MPN} MAKER=Diodes_Inc. ALIAS=TK-1N4148`

const part = (maker: object | undefined) => ({
  parts: [{ pk: 415, name: maker ? 'Switching diode' : MPN, ipn: 'DIO-0415' }],
  manufacturerParts: maker
    ? [
        {
          pk: 4151,
          part: 415,
          mpn: MPN,
          manufacturer: 7,
          manufacturer_name: 'Diodes Incorporated',
          ...maker,
        },
      ]
    : [],
})

/** A lot Research is identifying, against an InvenTree holding `seed`. */
async function identifying(t: TestContext, seed?: ReturnType<typeof part>) {
  const batch = await formedBatch(t, { stageInputs: true, identify: true, note: REEL })
  const { fixture, batchId } = batch
  const { fake, reader } = await fakeMatchReader(t, fixture)
  if (seed) {
    await fake.seedMatch(seed)
  }
  const session = tools(batch)
  const lotId = (await snapshotOf(fixture, batchId)).lots.find(
    (item) => item.origin === 'agent',
  )!.id
  const job = (await batch.successors(lotId)).find((row) => row.stage === 'research')!
  const { manifest, digest } = await inputOf(fixture, job.attempt_id)
  const { note, reliesOn } = citations(manifest)
  const researcher = await running(fixture, job.attempt_id)
  const evidence = { confidence: 'high', sources: [note] }

  const publish = async (kind: string, values: object) => {
    const published = await result(
      session.propose(researcher, {
        proposal: {
          schema_version: kind,
          subject_id: lotId,
          summary: 'What Research found.',
          sources: [note],
          relies_on: reliesOn,
          ...values,
        },
      }),
    )
    assert.strictEqual(published.ok, true, JSON.stringify(published))
    return String(published.id)
  }

  const settle = () => settleMatch(fixture, reader)
  const applied = () => applyPendingIdentityWork(fixture.writer.pool, fixture.config)

  return {
    batch,
    fixture,
    batchId,
    lotId,
    job,
    digest,
    fake,
    session,
    researcher,
    note,
    publish,
    settle,
    applied,
    amend: (mpn: string, manufacturer: string) =>
      publish('research-identity/1', {
        resolution: 'resolved',
        mpn,
        mpn_evidence: evidence,
        manufacturer,
        manufacturer_evidence: evidence,
      }),
    /** Research reads and acknowledges its inbox, as before each later publish. */
    acknowledge: async () => {
      const page = await result(session.read_inbox(researcher, { after_seq: '0' }))
      const token = page.read_token
      await result(session.read_inbox(researcher, { after_seq: '0', read_token: token }))
    },
    answer: async (option: string) => {
      const read = (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
      const asked = read.questions.find((item) => item.state === 'open')!
      const answered = await fixture.http(
        `/batches/${batchId}/match/questions/${asked.id}/answers`,
        {
          expected_question_revision: asked.revision,
          steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: option } }],
        },
      )
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    },
    toldResearch: () => toldValues(batch, job.job_id),
    toldLead: () => toldValues(batch, batch.leadJob),
    startPart: async (mpn: string) => {
      const refs = await catalogue(batch)
      await edit(fixture, batchId, {
        kind: 'start_part',
        label: 'Diode',
        lot_ids: [lotId],
        spec: {
          name: 'Diode',
          category: refs.category,
          parameters: [],
          manufacturer: { company: refs.company, mpn },
          supplier: null,
          tags: [],
        },
      })
      return refs
    },
  }
}

describe('value notices for a Match decision', () => {
  test('adding stock to a Part of another maker tells Research, before its work is ended', async (t) => {
    const lot = await identifying(t, part({}))
    await lot.amend(MPN, 'Vishay')
    assert.deepEqual(await lot.applied(), ['merged'])
    assert.deepEqual(await lot.settle(), ['question'])
    assert.deepEqual(await lot.toldResearch(), [])
    await lot.answer('add_stock_1')
    // The Part's MPN is Research's own, so only the maker was replaced.
    assert.deepEqual(await lot.toldResearch(), [
      ['manufacturer: Vishay -> Diodes Incorporated (match)'],
    ])
    assert.deepEqual(await lot.toldLead(), [])
  })

  test('a Part whose maker is another name of Research’s, or that lists none, replaces nothing', async (t) => {
    for (const seed of [part({ manufacturer_name: 'Vishay Semiconductors' }), part(undefined)]) {
      const lot = await identifying(t, seed)
      await lot.amend(MPN, 'Vishay')
      assert.deepEqual(await lot.applied(), ['merged'])
      assert.deepEqual(await lot.settle(), ['question'])
      await lot.answer('add_stock_1')
      assert.deepEqual(await lot.toldResearch(), [])
    }
  })

  test('the maker the lead wrote is told once, whatever companies are observed later', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { fake, reader } = await fakeMatchReader(t, fixture)
    await fake.seedMatch(part({}))
    const led = await ledLot(batch)
    await publishIdentity(batch, led, { mpn: MPN, manufacturer: 'Vishay' })
    assert.deepEqual(await settleMatch(fixture, reader), ['question'])
    const { questions } = (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
    const [asked] = questions.filter((item) => item.state === 'open')
    const answered = await fixture.http(`/batches/${batchId}/match/questions/${asked.id}/answers`, {
      expected_question_revision: asked.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'add_stock_1' } }],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    const told = [['manufacturer: Vishay -> Diodes Incorporated (match)']]
    assert.deepEqual(await toldValues(batch, batch.leadJob), told)
    // Review would read "Vishay" as this company from now on.
    await observeMaker(batch, randomUUID(), '63', 'Vishay Dale')
    // The count the lead gave, so the write judges the lot and tells nothing of its own.
    const quantity = { mode: 'set', value: '500' }
    await edit(fixture, batchId, { kind: 'lot', id: led.lot.id, quantity })
    assert.deepEqual(await toldValues(batch, batch.leadJob), told)
  })

  test('a Part found by its name that lists several makers’ is told of none it wasn’t called', async (t) => {
    const row = { part: 415, manufacturer: 3, manufacturer_name: 'Texas Instruments' }
    const lot = await identifying(t, {
      parts: [{ pk: 415, name: 'LM358', ipn: 'OPA-0415' }],
      manufacturerParts: [
        { ...row, pk: 4151, mpn: 'LM358AP' },
        { ...row, pk: 4152, mpn: 'LM358DT', manufacturer: 4, manufacturer_name: 'ST' },
      ],
    })
    await lot.amend('LM358', 'ST')
    assert.deepEqual(await lot.applied(), ['merged'])
    assert.deepEqual(await lot.settle(), ['question'])
    await lot.answer('add_stock_1')
    assert.deepEqual(await lot.toldResearch(), [])
  })

  test('a maker the Part lists under another MPN is not replaced', async (t) => {
    const row = { part: 415, manufacturer: 3, manufacturer_name: 'Texas Instruments' }
    const lot = await identifying(t, {
      parts: [{ pk: 415, name: 'LM358', ipn: 'OPA-0415' }],
      manufacturerParts: [
        { ...row, pk: 4151, mpn: 'LM358' },
        { ...row, pk: 4152, mpn: 'LM358DT', manufacturer: 4, manufacturer_name: 'ST' },
      ],
    })
    await lot.amend('LM358', 'ST')
    assert.deepEqual(await lot.applied(), ['merged'])
    assert.deepEqual(await lot.settle(), ['question'])
    await lot.answer('add_stock_1')
    assert.deepEqual(await lot.toldResearch(), [])
  })

  test('a maker InvenTree lists only once the lot is decided is told when Check again finds it', async (t) => {
    const lot = await identifying(t, part(undefined))
    await lot.amend(MPN, 'Vishay')
    await lot.applied()
    await lot.settle()
    await lot.answer('fill_gaps_1')
    assert.deepEqual(await lot.toldResearch(), [])
    await lot.fake.seedMatch({ parts: [], manufacturerParts: part({}).manufacturerParts })
    const checked = await lot.fixture.http(`/batches/${lot.batchId}/match/checks`, {
      lot_ids: [lot.lotId],
    })
    assert.strictEqual(checked.status, 202, JSON.stringify(checked.value))
    assert.deepEqual(await lot.settle(), ['keep'])
    assert.deepEqual(await lot.toldResearch(), [
      ['manufacturer: Vishay -> Diodes Incorporated (match)'],
    ])
  })

  test('a new Part decision gives no MPN or maker, so nobody is told', async (t) => {
    const lot = await identifying(t, part({}))
    await lot.amend(MPN, 'Vishay')
    await lot.applied()
    await lot.settle()
    await lot.answer('new_part')
    assert.deepEqual(await lot.toldResearch(), [])
  })
})

describe('value notices for Match answered in one batch', () => {
  test('a Part found by its IPN replaces an MPN the lead gave otherwise', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { fake, reader } = await fakeMatchReader(t, fixture)
    await fake.seedMatch(part({}))
    const binned = { kind: 'ipn', value: 'DIO-0415' }
    for (const [label, mpn] of [
      ['led 0603 red', '1N914'],
      ['16 mhz crystal', MPN],
    ]) {
      await publishIdentity(
        batch,
        await ledLot(batch, label),
        { mpn, manufacturer: 'Diodes' },
        { match_notes: [{ kind: 'alias', text: 'Its bin label.', key: binned }] },
      )
    }
    assert.deepEqual(await settleMatch(fixture, reader), ['question', 'question'])
    const { questions } = (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
    const answered = await fixture.http(`/batches/${batchId}/match/answers`, {
      answers: questions
        .filter((item) => item.state === 'open')
        .map((item) => ({
          question_id: item.id,
          expected_question_revision: item.revision,
          option_id: 'add_stock_1',
        })),
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.deepEqual(await toldValues(batch, batch.leadJob), [[`mpn: 1N914 -> ${MPN} (match)`]])
  })

  test('a lead that names another of the Part’s makers once it is decided is told nothing', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { fake, reader } = await fakeMatchReader(t, fixture)
    const row = { part: 415, manufacturer: 3, manufacturer_name: 'Texas Instruments' }
    await fake.seedMatch({
      parts: [{ pk: 415, name: 'LM358', ipn: 'OPA-0415' }],
      manufacturerParts: [
        { ...row, pk: 4151, mpn: 'LM358AP' },
        { ...row, pk: 4152, mpn: 'LM358DT', manufacturer: 4, manufacturer_name: 'ST' },
      ],
    })
    const led = await ledLot(batch)
    await publishIdentity(batch, led, { mpn: 'LM358AP', manufacturer: 'Texas Instruments' })
    await settleMatch(fixture, reader)
    const read = (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
    const asked = read.questions.find(
      (item) => item.lot_id === led.lot.id && item.state === 'open',
    )!
    const answered = await fixture.http(`/batches/${batchId}/match/questions/${asked.id}/answers`, {
      expected_question_revision: asked.revision,
      steps: [{ step_id: 'decision', value: { kind: 'choice', option_id: 'add_stock_1' } }],
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.deepEqual(await toldValues(batch, batch.leadJob), [])

    await publishIdentity(batch, led, { mpn: 'LM358DT', manufacturer: 'ST' })
    assert.deepEqual(await toldValues(batch, batch.leadJob), [])
  })

  test('an exact match is the agent’s own MPN and maker, so nobody is told', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true })
    const { fixture, batchId } = batch
    const { fake, reader } = await fakeMatchReader(t, fixture)
    await fake.seedMatch(part({}))
    const lead = await running(fixture, batch.leadAttempt)
    const { note } = citations((await inputOf(fixture, batch.leadAttempt)).manifest)
    await result(tools(batch).read_batch(lead, {}))
    const lots = [await batch.lot('led 0603 red'), await batch.lot('16 mhz crystal')]
    for (const lot of lots) {
      const snapshot = await snapshotOf(fixture, batchId)
      const [observationId] = lot.evidence_observation_ids!
      const observation = snapshot.evidence_observations!.find((item) => item.id === observationId)!
      const reading = { kind: 'evidence_observation', evidence_observation_id: observationId }
      const published = await result(
        tools(batch).propose(lead, {
          proposal: {
            schema_version: 'examine-identity/2',
            subject_id: lot.id,
            summary: 'A diode.',
            sources: [note],
            relies_on: {
              fields: ['identity'],
              sources: [
                note,
                { kind: 'observation_set', lot_id: lot.id, version: lot.observation_set_version! },
                { ...reading, revision: observation.revision },
              ],
            },
            markings: [{ observation_id: observationId, text: ['4148'] }],
            candidates: [
              { mpn: MPN, manufacturer: 'Diodes', confidence: 'high', sources: [reading] },
            ],
          },
        }),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    }
    assert.deepEqual(await settleMatch(fixture, reader), ['question', 'question'])
    const { questions } = (await fixture.http(`/batches/${batchId}/match`)).value as BatchMatchDto
    const answered = await fixture.http(`/batches/${batchId}/match/answers`, {
      answers: questions
        .filter((item) => item.state === 'open')
        .map((item) => ({
          question_id: item.id,
          expected_question_revision: item.revision,
          option_id: 'add_stock_1',
        })),
    })
    assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
    assert.deepEqual(await toldValues(batch, batch.leadJob), [])
  })
})

describe('value notices for Research’s identity', () => {
  test('each lot of a shared Part is told of its own Research’s choice, once', async (t) => {
    const batch = await formedBatch(t, { stageInputs: true, identify: true })
    const { fixture, batchId } = batch
    const { reader } = await fakeMatchReader(t, fixture)
    const lots = [await batch.lot('led 0603 red'), await batch.lot('16 mhz crystal')]
    const jobs = await Promise.all(
      lots.map(async (lot) =>
        (await batch.successors(lot.id)).find((row) => row.stage === 'research')!,
      ),
    )

    /** One lot's Research publishes, having read its inbox. */
    const publish = async (index: number, kind: string, values: (from: object) => object) => {
      // An amendment may not rely on the count, and an output that does says which value it used.
      const packaging = { lot_id: lots[index].id, field: 'packaging' }
      const relied =
        kind === 'research/1'
          ? {
              fields: ['identity', 'quantity'],
              values: [{ ...packaging, ref: valueRef(lots[index].id, 'packaging', null) }],
            }
          : {}
      const job = jobs[index]
      const { note, reliesOn } = citations((await inputOf(fixture, job.attempt_id)).manifest)
      const researcher = await running(fixture, job.attempt_id)
      const page = await result(tools(batch).read_inbox(researcher, { after_seq: '0' }))
      const token = page.read_token
      await result(tools(batch).read_inbox(researcher, { after_seq: '0', read_token: token }))
      const published = await result(
        tools(batch).propose(researcher, {
          proposal: {
            schema_version: kind,
            subject_id: lots[index].id,
            summary: 'What Research found.',
            sources: [note],
            relies_on: { ...reliesOn, ...relied },
            ...values({ confidence: 'high', sources: [note] }),
          },
        }),
      )
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    }

    for (const index of [0, 1]) {
      await publish(index, 'research-identity/1', (evidence) => ({
        resolution: 'resolved',
        mpn: MPN,
        mpn_evidence: evidence,
        manufacturer: 'Lite-On',
        manufacturer_evidence: evidence,
      }))
    }
    await applyPendingIdentityWork(fixture.writer.pool, fixture.config)
    await settleMatch(fixture, reader)
    const refs = await catalogue(batch)
    await edit(fixture, batchId, {
      kind: 'start_part',
      label: 'Diode',
      lot_ids: lots.map((lot) => lot.id),
      spec: {
        name: 'Diode',
        category: refs.category,
        parameters: [],
        manufacturer: { company: refs.company, mpn: MPN },
        supplier: null,
        tags: [],
      },
    })
    for (const index of [0, 1]) {
      await publish(index, 'research/1', (evidence) => ({
        manufacturer: {
          company: { choice: 'existing', reference: refs.company, ...evidence },
          mpn: `1N91${index}`,
          ...evidence,
        },
      }))
    }
    const told = async () => [
      await toldValues(batch, jobs[0].job_id),
      await toldValues(batch, jobs[1].job_id),
    ]
    const both = [[[`mpn: 1N910 -> ${MPN} (edit)`]], [[`mpn: 1N911 -> ${MPN} (edit)`]]]
    assert.deepEqual(await told(), both)
    assert.deepEqual(await toldValues(batch, batch.leadJob), [])
    // It stales the first lot's choice, so the model turns to the other's for both lots.
    await edit(fixture, batchId, {
      kind: 'lot',
      id: lots[0].id,
      quantity: { mode: 'set', value: '480' },
    })
    assert.deepEqual(await told(), both)
  })

  test('the operator’s MPN replaces the one Research amended, told once', async (t) => {
    const lot = await identifying(t)
    await lot.amend(MPN, 'Diodes')
    assert.deepEqual(await lot.applied(), ['merged'])
    await lot.settle()
    await lot.startPart('1N914')
    const [changes, ...more] = await lot.toldResearch()
    assert.include(changes, `mpn: ${MPN} -> 1N914 (edit)`)
    assert.include(changes, 'manufacturer: Diodes -> Lite-On (edit)')
    await lot.settle()
    assert.deepEqual(more, [])
    assert.lengthOf(await lot.toldResearch(), 1)
  })

  test('a Research amendment that contradicts the operator’s MPN asks in Match, and gives no value yet', async (t) => {
    const lot = await identifying(t)
    await lot.amend(MPN, 'Lite-On')
    await lot.applied()
    await lot.settle()
    await lot.startPart(MPN)
    assert.deepEqual(await lot.toldResearch(), [])
    await lot.acknowledge()
    await lot.amend('1N914', 'Lite-On')
    assert.deepEqual(await lot.applied(), ['question'])
    assert.deepEqual(await lot.toldResearch(), [])
  })

  test('Research’s catalogue choice against the operator’s is told in its own publish, once', async (t) => {
    const lot = await identifying(t)
    await lot.amend(MPN, 'Lite-On')
    await lot.applied()
    await lot.settle()
    const { company } = await lot.startPart(MPN)
    await lot.acknowledge()
    const choice = {
      company: { choice: 'existing', reference: company, confidence: 'high', sources: [lot.note] },
      mpn: '1N914',
      confidence: 'high',
      sources: [lot.note],
    }
    await lot.publish('research/1', { manufacturer: choice })
    assert.deepEqual(await lot.toldResearch(), [[`mpn: 1N914 -> ${MPN} (edit)`]])
    await lot.publish('research/1', { manufacturer: choice })
    assert.lengthOf(await lot.toldResearch(), 1)
  })

  test('evidence removal alone tells nobody', async (t) => {
    const lot = await identifying(t)
    await lot.amend(MPN, 'Diodes')
    await lot.applied()
    await lot.settle()
    await lot.startPart(MPN)
    const before = await lot.toldResearch()
    await grantMedia(lot.fixture.db.pool, lot.fixture.api.name, 'api')
    const media = await lot.fixture.db.pool.query<{ revision: string; evidence_id: string }>(
      `SELECT b.revision::text, e.id AS evidence_id FROM media_batch b
       JOIN media_evidence e ON e.batch_id=b.batch_id WHERE b.batch_id=$1 LIMIT 1`,
      [lot.batchId],
    )
    await editMedia(lot.fixture.api.pool, lot.fixture.config, lot.batchId, randomUUID(), {
      expected_revision: media.rows[0].revision,
      change: { kind: 'remove', evidence_ids: [media.rows[0].evidence_id] },
    })
    assert.deepEqual(await lot.toldResearch(), before)
  })
})
