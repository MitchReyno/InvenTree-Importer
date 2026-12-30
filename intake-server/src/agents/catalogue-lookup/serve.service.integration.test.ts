import { assert, describe, test } from 'vitest'
import { validate } from '@invimport/contracts'
import type { TestHooks } from '@invimport/test-kit'
import { researchSession } from '#test/support/catalogue-lookups.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { formedBatch, type FormedBatchOptions } from '#test/support/lot-pipeline.ts'
import { citations, researchOutput, result } from '#test/support/stage-outputs.ts'
import { observe } from '#test/support/stage-profile.ts'
import {
  CATALOGUE_LOOKUPS_PER_ATTEMPT,
  RESEARCH_OBSERVATION_CAPACITY,
  TEMPLATE_OBSERVATION_CAPACITY,
} from './lookup-model.ts'
import { catalogueLookupServer } from './serve.service.ts'
import { edit, setAutoTags } from '#test/support/batch-routes.ts'
import { inputOf } from '#test/support/stage-sessions.ts'

useSystemClock()

async function researching(t: TestHooks, options: FormedBatchOptions = {}) {
  const batch = await formedBatch(t, options)
  return { batch, fixture: batch.fixture, ...(await researchSession(batch)) }
}

const companies = (length: number) =>
  Array.from({ length }, (_, index) => ({
    model: 'company',
    pk: String(500 + index),
    label: `Company ${index}`,
    mapping: { kind: 'company', manufacturer: true, supplier: false },
  }))

/** Asserts that a call is refused, with its code and words. */
const refusals =
  (look: Awaited<ReturnType<typeof researching>>['look']) =>
  async (args: object, code: string, says: RegExp) => {
    const answer = await look(args)
    assert.strictEqual(answer.error, code)
    assert.match(answer.message!, says)
  }

describe('a Research session looks the catalogue up in InvenTree through the web process', () => {
  test('a new batch’s session finds an existing category, reads it and cites it', async (t) => {
    const { fixture, look, session, token, attemptId, lot, observations } = await researching(t)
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

    // Found again it has its reference, and reading it again saves nothing more.
    const again = await look({ kind: 'category', search: 'memory' })
    assert.deepEqual(
      again.inventree?.state === 'searched' &&
        again.inventree.results.map(({ pk, reference }) => [pk, reference?.observation_id]),
      [
        ['12', undefined],
        ['34', saved.id],
      ],
    )
    assert.deepEqual((await look({ kind: 'category', pk: '34' })).vocabulary, read.vocabulary)
    assert.lengthOf(await observations(), 1)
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
    const { fixture, look, session, token, attemptId, lot, observations } = await researching(t)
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
    assert.deepEqual((await look({ kind: 'company', pk: '62' })).vocabulary, read.vocabulary)
    assert.lengthOf(await observations(), 1)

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

  test('a category’s templates are listed, read with their links and cited', async (t) => {
    const { fixture, look, session, token, attemptId, lot, observations } = await researching(t)
    const category = await look({ kind: 'category', pk: '12' })
    const listing = { kind: 'category_parameter', category: '12' }
    const listed = await look(listing)
    assert.isUndefined(listed.vocabulary)
    assert.deepEqual(listed.inventree, {
      state: 'searched',
      kind: 'category_parameter',
      results: [
        { pk: '81', name: 'Terminal Count', template: '71' },
        { pk: '83', name: 'Access Mode', template: '73', unusable: true },
        { pk: '82', name: 'Mounting Type', template: '74', inherited: true },
      ],
      total: 3,
    })

    const read = await look({ kind: 'category_parameter', pk: '81' })
    const [link, template] = read.vocabulary!.entries.map(({ reference }) => reference)
    assert.sameDeepMembers(
      (await observations()).map(({ id, model, pk }) => [id, model, pk]).slice(1),
      [
        [link.observation_id, 'category_parameter', '81'],
        [template.observation_id, 'parameter_template', '71'],
      ],
    )
    const again = await look(listing)
    assert.deepInclude(again.inventree?.state === 'searched' && again.inventree.results[0], {
      reference: link,
      template_reference: template,
    })
    assert.deepEqual(
      (await look({ kind: 'category_parameter', pk: '81' })).vocabulary,
      read.vocabulary,
    )
    assert.lengthOf(await observations(), 3)

    // Not linked to the category, so it is found by name and cited alone.
    const found = await look({ kind: 'parameter_template', search: 'access' })
    assert.deepEqual(found.inventree?.state === 'searched' && found.inventree.results, [
      { pk: '73', name: 'Access Mode', unusable: true },
      { pk: '72', name: 'Access Time', units: 'ns' },
    ])
    const unlinked = await look({ kind: 'parameter_template', pk: '72' })

    const { manifest } = await inputOf(fixture, attemptId)
    const { note } = citations(manifest)
    const parameter = (name: string, value: string, more: object) => ({
      name,
      value,
      sources: [note],
      confidence: 'high',
      ...more,
    })
    const proposed = await result(
      session.propose(token, {
        proposal: researchOutput(lot.id, manifest, {
          category: {
            choice: 'existing',
            reference: category.vocabulary!.entries[0].reference,
            reason: 'It holds memory.',
            sources: [note],
            confidence: 'high',
          },
          parameters: [
            parameter('Terminal Count', '24', { template, category_mapping: link }),
            parameter('Access Time', '150 ns', {
              template: unlinked.vocabulary!.entries[0].reference,
              category_mapping: null,
            }),
          ],
        }),
      }),
    )
    assert.strictEqual(proposed.ok, true, JSON.stringify(proposed))
  })

  test('only the half of a pair the batch lacks is saved', async (t) => {
    const { batch, fixture, look, asking, web, observations } = await researching(t)
    const held = {
      model: 'parameter_template',
      pk: '71',
      label: 'Terminal Count',
      mapping: { kind: 'parameter_template', model_type: null, enabled: true },
    }
    // The operator reads the template after the session asked, before the web process saves.
    const { answer } = await asking({ kind: 'category_parameter', pk: '81' })
    await observe(fixture, batch.batchId, [held])
    const server = web()
    await server.pass()
    await server.idle()
    const [link, template] = (await answer).vocabulary!.entries
    const saved = await observations()
    assert.sameDeepMembers(
      saved.map(({ id, model }) => [id, model]),
      [
        [template.reference.observation_id, 'parameter_template'],
        [link.reference.observation_id, 'category_parameter'],
      ],
    )

    // A link without its template isn't the whole answer, so the template is read.
    await observe(fixture, batch.batchId, [
      {
        model: 'category_parameter',
        pk: '84',
        label: 'Category 40 / template 72',
        mapping: { kind: 'category_parameter', category_id: '40', template_id: '72' },
      },
    ])
    const whole = await look({ kind: 'category_parameter', pk: '84' })
    assert.strictEqual(whole.vocabulary!.entries.length, 2)
    assert.sameDeepMembers(
      (await observations()).slice(2).map(({ model, pk }) => [model, pk]),
      [
        ['category_parameter', '84'],
        ['parameter_template', '72'],
      ],
    )
  })

  test('templates stop short of the limit, whole pairs at a time, and companies go on', async (t) => {
    const { batch, fixture, look, observations } = await researching(t)
    await observe(fixture, batch.batchId, companies(TEMPLATE_OBSERVATION_CAPACITY - 1))
    const refused = await look({ kind: 'category_parameter', pk: '81' })
    assert.strictEqual(refused.error, 'capacity_reached')
    assert.match(refused.message!, /leave the template null/)
    assert.strictEqual((await observations()).length, TEMPLATE_OBSERVATION_CAPACITY - 1)
    assert.strictEqual((await look({ kind: 'parameter_template', pk: '71' })).ok, true)
    // The template is held now, but its link has no room left.
    assert.strictEqual(
      (await look({ kind: 'category_parameter', pk: '81' })).error,
      'capacity_reached',
    )
    assert.strictEqual((await look({ kind: 'company', pk: '62' })).ok, true)
  })

  test('each reason for no template or link is said', async (t) => {
    const { look, target, rows, observations } = await researching(t)
    const refused = refusals(look)
    const links = { kind: 'category_parameter' }
    await refused({ ...links, category: '99' }, 'validation_failed', /no category 99/)
    await refused({ ...links, pk: '99' }, 'validation_failed', /List the category’s links again/)
    await refused({ ...links, pk: '83' }, 'validation_failed', /doesn't let a Part/)
    await refused(
      { kind: 'parameter_template', pk: '73' },
      'validation_failed',
      /doesn't let a Part/,
    )
    await refused({ ...links, category: '12', search: 'x' }, 'validation_failed', /alone/)
    await refused({ kind: 'category', category: '12' }, 'validation_failed', /alone/)
    target.state.down = true
    await refused({ ...links, pk: '81' }, 'tool_unavailable', /isn't known whether/)
    assert.deepEqual((await look({ ...links, category: '12' })).inventree, {
      state: 'not_searched',
      reason: 'unavailable',
    })
    assert.deepEqual(
      (await rows()).map(({ state }) => state),
      ['not_found', 'not_found', 'unusable', 'unusable', 'unavailable', 'unavailable'],
    )
    assert.deepEqual(await observations(), [])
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
    const refused = refusals(look)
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
    // Only a search InvenTree didn't answer lists more than a page.
    target.state.down = true
    const search = { kind: 'category', search: 'memory' }
    const first = await look(search)
    assert.strictEqual(first.vocabulary!.total, 51)
    const asked = target.asked.length
    const next = await look({ ...search, page_token: first.vocabulary!.next_page_token })
    assert.strictEqual(next.vocabulary!.entries.length, 1)
    for (const args of [
      {},
      { search: 'memory' },
      { kind: 'category_parameter', search: 'memory' },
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

  test('with Auto on, tags are searched and suggested with what the searches established', async (t) => {
    const { batch, fixture, lookTags, look, session, token, attemptId, jobId, lot, target, rows } =
      await researching(t, { autoTags: true })
    const { manifest } = await inputOf(fixture, attemptId)
    const { note } = citations(manifest)
    const propose = (...names: string[]) => {
      const tags = names.map((name) => ({ name, sources: [note], confidence: 'medium' }))
      const proposal = researchOutput(lot.id, manifest, { tags })
      return result(session.propose(token, { proposal }))
    }

    // A category's search says nothing about a tag of the same name.
    await look({ kind: 'category', search: 'memory' })
    assert.strictEqual((await propose('Memory')).ok, true)

    const found = await lookTags({ search: 'mount' })
    assert.deepEqual(found.tags, { state: 'searched', names: ['Surface mount'], total: 1 })
    assert.strictEqual((await propose('SURFACE MOUNT', 'Mounting kit', 'Memory')).ok, true)

    const all = await lookTags({})
    assert.deepEqual(all.tags, {
      state: 'searched',
      names: ['Memory', 'Surface mount', 'Through hole'],
      total: 3,
    })
    assert.strictEqual((await propose('Obsolete')).ok, true)
    assert.isEmpty((await rows()).filter(({ observation_id: id }) => id !== null))

    const { jobs } = (await fixture.http(`/batches/${batch.batchId}/processing`)).value as {
      jobs: {
        id: string
        proposals: { value: { tags?: { name: string }[] }; tag_checks?: string[] }[]
      }[]
    }
    const shown = jobs
      .find((job) => job.id === jobId)!
      .proposals.filter(({ value }) => value.tags)
      .map(({ value, tag_checks: checks }) =>
        value.tags!.map(({ name }, at) => `${name}: ${checks?.[at]}`).join(', '),
      )
    assert.sameMembers(shown, [
      'Memory: unchecked',
      'SURFACE MOUNT: name_exists, Mounting kit: checked, Memory: unchecked',
      'Obsolete: checked',
    ])
    const { entries } = (
      await fixture.http(`/batches/${batch.batchId}/processing/${jobId}/history`)
    ).value as { entries: { details: { tag_checks?: string[] } }[] }
    const marks = entries.flatMap(({ details }) => (details.tag_checks ? [details.tag_checks] : []))
    assert.sameDeepMembers(marks, [
      ['unchecked'],
      ['name_exists', 'checked', 'unchecked'],
      ['checked'],
    ])

    const twice = await propose('Reel', 'reel')
    assert.strictEqual(twice.error, 'validation_failed')
    assert.match(twice.message!, /as one/)
    target.state.down = true
    const down = await lookTags({ search: 'reel' })
    assert.deepEqual(down.tags, { state: 'not_searched', reason: 'unavailable' })
  })

  test('once Auto is turned off, a session sealed with it can neither read nor suggest tags', async (t) => {
    const { batch, fixture, asking, web, lookTags, session, token, attemptId, lot } =
      await researching(t, { autoTags: true })
    const { manifest } = await inputOf(fixture, attemptId)
    const tags = [{ name: 'Memory', sources: [citations(manifest).note], confidence: 'high' }]
    const proposal = researchOutput(lot.id, manifest, { tags })

    // Turned off while the search is waiting: its answer is refused too.
    const { answer } = await asking({ search: 'memory' }, 'read_tags')
    await setAutoTags(fixture, batch.batchId, false)
    const server = web()
    await server.pass()
    await server.idle()
    assert.strictEqual((await answer).error, 'tool_not_allowed')
    assert.strictEqual((await lookTags({})).error, 'tool_not_allowed')
    const refused = await result(session.propose(token, { proposal }))
    assert.strictEqual(refused.error, 'validation_failed')
    const { tags: _tags, ...untagged } = proposal as typeof proposal & { tags: object[] }
    assert.strictEqual((await result(session.propose(token, { proposal: untagged }))).ok, true)

    await setAutoTags(fixture, batch.batchId, true)
    assert.strictEqual((await lookTags({})).ok, true)
    assert.strictEqual((await result(session.propose(token, { proposal }))).ok, true)
  })

  test('a session sealed with Auto off gets no tags after it is turned on', async (t) => {
    const { batch, fixture, lookTags, session, token, attemptId, lot } = await researching(t)
    await setAutoTags(fixture, batch.batchId, true)
    const { manifest } = await inputOf(fixture, attemptId)
    assert.strictEqual((await lookTags({})).error, 'tool_not_allowed')
    const tags = [{ name: 'Memory', sources: [citations(manifest).note], confidence: 'high' }]
    const proposal = researchOutput(lot.id, manifest, { tags })
    const refused = await result(session.propose(token, { proposal }))
    assert.strictEqual(refused.error, 'validation_failed')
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
