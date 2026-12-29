import { assert, describe, test } from 'vitest'
import { validate } from '@invimport/contracts'
import { researchSession } from '#test/support/catalogue-lookups.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { citations, researchOutput, result } from '#test/support/stage-outputs.ts'
import { observe } from '#test/support/stage-profile.ts'
import { CATALOGUE_LOOKUPS_PER_ATTEMPT, RESEARCH_OBSERVATION_CAPACITY } from './lookup-model.ts'
import { catalogueLookupServer } from './serve.service.ts'
import { edit } from '#test/support/batch-routes.ts'
import { inputOf } from '#test/support/stage-sessions.ts'

useSystemClock()

async function researching(t: Parameters<typeof formedBatch>[0]) {
  const batch = await formedBatch(t)
  return { batch, fixture: batch.fixture, ...(await researchSession(batch)) }
}

const companies = (length: number) =>
  Array.from({ length }, (_, index) => ({
    model: 'company',
    pk: String(500 + index),
    label: `Company ${index}`,
    mapping: { kind: 'company', manufacturer: true, supplier: false },
  }))

describe('a Research session looks the catalogue up in InvenTree through the web process', () => {
  test('a new batch’s session finds an existing category, reads it and cites it', async (t) => {
    const { fixture, look, session, token, target, attemptId, lot, observations } =
      await researching(t)
    const found = await look({ kind: 'category', search: 'memory' })
    assert.strictEqual(found.vocabulary!.total, 0)
    assert.deepEqual(found.inventree, {
      state: 'searched',
      kind: 'category',
      results: [
        { pk: '12', name: 'Memory', path: 'ICs/Memory' },
        { pk: '34', name: 'Memory', path: 'Modules/Memory' },
      ],
      total: 2,
    })
    assert.deepEqual(await observations(), [])

    const read = await look({ kind: 'category', pk: '34' })
    const [entry] = read.vocabulary!.entries
    const [saved] = await observations()
    assert.strictEqual(entry.path, 'Modules/Memory')
    assert.deepEqual(
      [saved.id, saved.pk, saved.path, saved.structural],
      [entry.reference.observation_id, '34', 'Modules/Memory', false],
    )

    // Found again it has its reference, and reading it again asks InvenTree nothing.
    const again = await look({ kind: 'category', search: 'memory' })
    assert.deepEqual(
      again.inventree?.state === 'searched' &&
        again.inventree.results.map(({ pk, reference }) => [pk, reference?.observation_id]),
      [
        ['12', undefined],
        ['34', saved.id],
      ],
    )
    const asked = target.asked.length
    assert.deepEqual((await look({ kind: 'category', pk: '34' })).vocabulary, read.vocabulary)
    assert.strictEqual(target.asked.length, asked)
    for (const { image_items: _images, ...answer } of [found, read, again] as (typeof found &
      Partial<{ image_items: number }>)[]) {
      validate('SessionToolResult', answer)
    }

    const { manifest } = await inputOf(fixture, attemptId)
    const { note } = citations(manifest)
    const proposed = await result(
      session.propose(token, {
        proposal: researchOutput(lot.id, manifest, {
          category: {
            choice: 'existing',
            reference: entry.reference,
            reason: 'It holds memory modules.',
            sources: [note],
            confidence: 'high',
          },
        }),
      }),
    )
    assert.strictEqual(proposed.ok, true, JSON.stringify(proposed))
  })

  test('a maker written in full is found by its shorter name, read and cited', async (t) => {
    const { fixture, look, session, token, attemptId, lot, observations, target } =
      await researching(t)
    const found = await look({ kind: 'company', search: 'National Semiconductor Corporation' })
    // Every match is listed: which one is the maker is for Research, then the operator.
    assert.deepEqual(found.inventree, {
      state: 'searched',
      kind: 'company',
      results: [
        { pk: '61', name: 'National Instruments' },
        { pk: '62', name: 'National Semiconductor' },
      ],
      total: 2,
    })
    const supplier = await look({ kind: 'company', search: 'rockby' })
    assert.deepEqual(supplier.inventree?.state === 'searched' && supplier.inventree.results, [
      { pk: '63', name: 'Rockby Electronics', not_manufacturer: true },
    ])
    assert.deepEqual(await observations(), [])

    const read = await look({ kind: 'company', pk: '62' })
    const { reference } = read.vocabulary!.entries[0]!
    const [saved] = await observations()
    assert.deepEqual(
      [saved.id, saved.model, saved.label],
      [reference.observation_id, 'company', 'National Semiconductor'],
    )
    assert.deepEqual(saved.mapping, { kind: 'company', manufacturer: true, supplier: false })
    const asked = target.asked.length
    assert.deepEqual((await look({ kind: 'company', pk: '62' })).vocabulary, read.vocabulary)
    assert.strictEqual(target.asked.length, asked)

    const { manifest } = await inputOf(fixture, attemptId)
    const { note } = citations(manifest)
    const proposed = await result(
      session.propose(token, {
        proposal: researchOutput(lot.id, manifest, {
          manufacturer: {
            company: { choice: 'existing', reference, sources: [note], confidence: 'high' },
            mpn: 'NMC27C16Q',
            sources: [note],
            confidence: 'high',
          },
        }),
      }),
    )
    assert.strictEqual(proposed.ok, true, JSON.stringify(proposed))
  })

  test('a company that can’t be read is never said to be missing', async (t) => {
    const { look, target, observations } = await researching(t)
    const missing = await look({ kind: 'company', pk: '99' })
    assert.match(missing.message!, /InvenTree has no company 99/)
    target.state.down = true
    const unread = await look({ kind: 'company', pk: '62' })
    assert.strictEqual(unread.error, 'tool_unavailable')
    assert.match(unread.message!, /isn't known whether it has this company/)
    assert.deepEqual((await look({ kind: 'company', search: 'national' })).inventree, {
      state: 'not_searched',
      reason: 'unavailable',
    })
    assert.deepEqual(await observations(), [])
  })

  test('each reason a category has no reference is said, and none is saved', async (t) => {
    const { look, target, rows, observations } = await researching(t)
    const refused = async (args: object, code: string, says: RegExp) => {
      const answer = await look(args)
      assert.strictEqual(answer.error, code)
      assert.match(answer.message!, says)
    }
    await refused({ kind: 'category', pk: '99' }, 'validation_failed', /no category 99/)
    await refused({ kind: 'category', pk: '5' }, 'validation_failed', /only subcategories/)
    await refused({ kind: 'category', pk: '12', search: 'memory' }, 'validation_failed', /alone/)
    await refused({ kind: 'category', search: 'a\tb' }, 'validation_failed', /plain text/)
    target.state.down = true
    await refused({ kind: 'category', pk: '12' }, 'tool_unavailable', /Carry on/)
    assert.deepEqual((await look({ kind: 'category', search: 'memory' })).inventree, {
      state: 'not_searched',
      reason: 'unavailable',
    })
    assert.deepEqual(
      (await rows()).map(({ state }) => state),
      ['not_found', 'parent_only', 'unavailable', 'unavailable'],
    )
    assert.deepEqual(await observations(), [])
  })

  test('other kinds and later pages ask InvenTree nothing', async (t) => {
    const { batch, fixture, look, target } = await researching(t)
    await observe(
      fixture,
      batch.batchId,
      Array.from({ length: 51 }, (_, index) => ({
        model: 'category',
        pk: String(200 + index),
        label: `Memory ${index}`,
        mapping: { kind: 'category' },
      })),
    )
    const search = { kind: 'category', search: 'memory' }
    const first = await look(search)
    assert.strictEqual(first.vocabulary!.total, 51)
    const asked = target.asked.length
    const next = await look({ ...search, page_token: first.vocabulary!.next_page_token })
    assert.strictEqual(next.vocabulary!.entries.length, 1)
    for (const args of [
      {},
      { search: 'memory' },
      { kind: 'parameter_template', search: 'memory' },
    ]) {
      assert.isUndefined((await look(args)).inventree)
    }
    assert.strictEqual(target.asked.length, asked)
  })

  test('a category held as parent-only is no vocabulary, and is looked up again by ID', async (t) => {
    const { fixture, batch, look } = await researching(t)
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,mapping,
         path,structural)
       SELECT gen_random_uuid(),id,target_id,target_context_id,'category','5','ICs',
         '{"kind":"category"}','ICs',true
       FROM capture_batch WHERE id=$1`,
      [batch.batchId],
    )
    const found = await look({ kind: 'category', search: 'ics' })
    assert.strictEqual(found.vocabulary!.total, 0)
    assert.deepInclude(found.inventree, { state: 'searched', total: 2 })
    assert.deepEqual(found.inventree?.state === 'searched' && found.inventree.results[0], {
      pk: '5',
      name: 'ICs',
      path: 'ICs',
      parent_only: true,
    })
    assert.match((await look({ kind: 'category', pk: '5' })).message!, /only subcategories/)
  })

  test('a wait holds no lock, ends at its limit, and drops a later answer', async (t) => {
    const { batch, fixture, asking, target, rows, web } = await researching(t)
    const { answer } = await asking({ kind: 'category', pk: '12' })
    await edit(fixture, batch.batchId, {
      kind: 'note',
      subject_id: null,
      text: 'Added while Research waits.',
    })
    await fixture.db.pool.query(
      "UPDATE agent_catalogue_lookup SET expires_at=clock_timestamp() - interval '1 second'",
    )
    const server = web()
    await server.pass()
    await server.idle()
    assert.strictEqual((await answer).error, 'tool_unavailable')
    assert.strictEqual((await rows())[0]!.state, 'expired')
    assert.deepEqual(target.asked, [])
  })

  test('without a configured InvenTree nothing is read', async (t) => {
    const { fixture, look, rows } = await researching(t)
    const none = catalogueLookupServer(fixture.api.pool, fixture.config, undefined)
    assert.deepEqual((await look({ kind: 'category', search: 'memory' }, none)).inventree, {
      state: 'not_searched',
      reason: 'unavailable',
    })
    assert.strictEqual((await rows())[0]!.state, 'unavailable')
  })

  test('two web processes answering one read save one observation', async (t) => {
    const { asking, web, observations } = await researching(t)
    const { answer } = await asking({ kind: 'category', pk: '12' })
    const servers = [web(), web()]
    await Promise.all(servers.map((server) => server.pass()))
    await Promise.all(servers.map((server) => server.idle()))
    assert.strictEqual((await answer).ok, true)
    assert.strictEqual((await observations()).length, 1)
  })

  test('a session stops at its lookup limit, and Research leaves the operator room', async (t) => {
    const { batch, fixture, look, attemptId, rows } = await researching(t)
    await observe(fixture, batch.batchId, companies(RESEARCH_OBSERVATION_CAPACITY))
    assert.strictEqual((await look({ kind: 'category', pk: '12' })).error, 'capacity_reached')
    assert.strictEqual((await rows())[0]!.state, 'full')

    await fixture.db.pool.query(
      `INSERT INTO agent_catalogue_lookup(id,attempt_id,batch_id,actor_id,target_id,target_context_id,
         model,query,expires_at,state,settled_at)
       SELECT gen_random_uuid(),attempt_id,batch_id,actor_id,target_id,target_context_id,
         model,'x',now(),'expired',now()
       FROM agent_catalogue_lookup, generate_series(2,$2) WHERE attempt_id=$1`,
      [attemptId, CATALOGUE_LOOKUPS_PER_ATTEMPT],
    )
    const limited = await look({ kind: 'category', search: 'memory' })
    assert.deepEqual(limited.inventree, { state: 'not_searched', reason: 'limit_reached' })
    assert.strictEqual((await look({ kind: 'category', pk: '12' })).error, 'capacity_reached')
    assert.strictEqual((await rows()).length, CATALOGUE_LOOKUPS_PER_ATTEMPT)
  })

  test('a new category is published with what the session’s searches established', async (t) => {
    const { batch, fixture, look, session, token, attemptId, jobId, lot, target } =
      await researching(t)
    const { manifest } = await inputOf(fixture, attemptId)
    const { note } = citations(manifest)
    const propose = async (name: string) => {
      const category = {
        choice: 'proposed_new',
        name,
        reason: 'InvenTree has none.',
        sources: [note],
        confidence: 'medium',
      }
      const proposal = researchOutput(lot.id, manifest, { category })
      const published = await result(session.propose(token, { proposal }))
      assert.strictEqual(published.ok, true, JSON.stringify(published))
    }
    await propose('Memory')
    await look({ kind: 'category', search: 'memory' })
    await propose('Memory')
    await propose('Memory cards')
    target.state.down = true
    await look({ kind: 'category', search: 'crystal' })
    await propose('Crystals')

    const { jobs } = (await fixture.http(`/batches/${batch.batchId}/processing`)).value as {
      jobs: {
        id: string
        proposals: { value: { category?: { name?: string } }; category_check?: string }[]
      }[]
    }
    const shown = jobs
      .find((job) => job.id === jobId)!
      .proposals.map(({ value, category_check: check }) => `${value.category?.name}: ${check}`)
    assert.sameMembers(shown, [
      'Memory: unchecked',
      'Memory: name_exists',
      'Memory cards: checked',
      'Crystals: unchecked',
    ])
  })

  test('each role can do only its own half of the exchange', async (t) => {
    const { fixture, look } = await researching(t)
    await look({ kind: 'category', search: 'memory' })
    const denied = async (role: 'api' | 'runner', statement: string) => {
      const outcome = await fixture[role].pool.query(statement).then(
        () => 'allowed',
        (error: { code?: string }) => error.code,
      )
      assert.strictEqual(outcome, '42501', `${role}: ${statement}`)
    }
    await denied('runner', "UPDATE agent_catalogue_lookup SET matches='[]', total=0")
    await denied('runner', 'DELETE FROM agent_catalogue_lookup')
    await denied('api', "UPDATE agent_catalogue_lookup SET query='x'")
    await denied('api', 'DELETE FROM agent_catalogue_lookup')
    // Its own columns too, once the request is settled.
    for (const role of ['api', 'runner'] as const) {
      const outcome = await fixture[role].pool
        .query("UPDATE agent_catalogue_lookup SET state='pending', settled_at=NULL")
        .then(
          () => 'allowed',
          (error: Error) => error.message,
        )
      assert.strictEqual(outcome, 'catalogue_lookup_settled', role)
    }
  })
})
