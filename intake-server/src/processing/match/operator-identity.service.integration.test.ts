import type { Pool } from 'pg'
import { randomUUID } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { cleanupScope, testStep, type TestHooks } from '@invimport/test-kit'
import { check, fc } from '@invimport/test-kit/sequence'
import { namesCompany } from './keys.ts'
import { decodeIdentity, operatorKeysOf, readMatch } from './state.service.ts'
import { transaction } from '#/db/database.ts'
import { edit, snapshotOf } from '#test/support/batch-routes.ts'
import { MPN } from '#test/support/known-parts.ts'

import { researchOnOperatorLot } from '#test/support/operator-lot-research.ts'

useSystemClock()

describe('operator-identity.service', () => {
  const goesStale = (fixture: { db: { pool: Pool } }, proposalId: string) =>
    fixture.db.pool.query(
      "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES ($1,'answer_received')",
      [proposalId],
    )

  /** An operator lot moved off an existing Part by that decision, and ways to fill its new draft. */
  async function movedLot(t: TestHooks) {
    const lot = await researchOnOperatorLot(t, MPN, 'question', 'add_stock_1')
    const { fixture, batchId, a, part } = lot
    const first = (await snapshotOf(fixture, batchId)).parts.find(({ id }) => id === part.id)!
    assert.ok(first.choice.mode === 'create')
    const { spec } = first.choice
    const at = fixture.config.targetContextId
    const shop = {
      observation_id: randomUUID(),
      target_context_id: at,
      model: 'company',
      pk: '9',
    }
    await fixture.db.pool.query(
      `INSERT INTO capture_observation(id,batch_id,target_id,target_context_id,model,pk,label,observed_at,mapping)
       VALUES ($1,$2,$3,$4,'company','9','Shop',now(),$5)`,
      [
        ...[shop.observation_id, batchId, fixture.config.targetId, at],
        { kind: 'company', manufacturer: false, supplier: true },
      ],
    )
    await lot.decideAgain()
    await lot.decide('new_part')
    /** The manufacturers drafted so far, by name. */
    const makers = new Map<string, string>()
    const partOf = async () =>
      (await snapshotOf(fixture, batchId)).lots.find(({ id }) => id === a.id)!.part_subject_id!
    return {
      ...lot,
      /** Gives the lot's draft this name, MPN and SKU, by InvenTree's maker or a drafted one. */
      draft: async (
        name: string,
        mpn: string | null,
        { by, sku }: { by?: string; sku?: string } = {},
      ) => {
        let { company } = spec.manufacturer!
        if (by && !makers.has(by)) {
          const id = randomUUID()
          const drafts = [{ draft_id: id, kind: 'manufacturer', value: { name: by } }]
          await edit(fixture, batchId, { kind: 'catalogue_draft', op: 'create', drafts })
          makers.set(by, id)
        }
        if (by) {
          company = { draft_id: makers.get(by)!, kind: 'manufacturer' }
        }
        const manufacturer = mpn === null ? null : { company, mpn }
        await edit(fixture, batchId, {
          kind: 'part',
          id: await partOf(),
          choice: {
            mode: 'create',
            spec: {
              ...spec,
              name,
              manufacturer,
              supplier: sku ? { company: shop, sku } : null,
            },
          },
        })
      },
      /** Clears everything the lot's draft gives. */
      empty: async () => {
        const choice = { mode: 'unset' }
        await edit(fixture, batchId, { kind: 'part', id: await partOf(), choice })
      },
      /** The operator moves it to another empty draft. */
      moveAway: async (label: string) => {
        await edit(fixture, batchId, { kind: 'add_part', label })
        const { parts } = await snapshotOf(fixture, batchId)
        const { id } = parts.find((item) => item.label === label)!
        await edit(fixture, batchId, { kind: 'lot', id: a.id, part_subject_id: id })
      },
      /** Whether its Part is one InvenTree has. */
      targeted: async () => {
        const id = await partOf()
        const { parts } = await snapshotOf(fixture, batchId)
        return parts.find((item) => item.id === id)!.choice.mode === 'set'
      },
      /** The identifiers Match holds as the operator's own, but for the names its draft gives. */
      given: () =>
        transaction(fixture.db.pool, async (client) => {
          const row = (await readMatch(client, a.id))!
          const keys = await operatorKeysOf(client, a.id, decodeIdentity(row))
          return keys.flatMap((key) => {
            if (key.kind === 'sku') {
              return [`${key.supplier} (${key.supplier_pk}) ${key.sku}`]
            }
            assert.ok(key.kind === 'mpn', JSON.stringify(key))
            const named = !namesCompany(key) && ['A resistor', 'Renamed'].includes(key.mpn)
            return named ? [] : [`${key.manufacturer} ${key.mpn}`]
          })
        }),
      mpns: async () =>
        (await lot.now()).keys.flatMap((key) => (key.kind === 'mpn' ? [key.mpn] : [])),
    }
  }

  test('keeps the operator’s identifiers and the decision, whatever else is edited', async (t) => {
    const lot = await movedLot(t)
    const stands = async () => {
      assert.deepEqual(await lot.mpns(), [MPN])
      assert.strictEqual((await lot.now()).identity_revision, '1')
      assert.deepEqual((await lot.now()).outcome?.basis, {
        kind: 'decision',
        decision: 'new_part',
      })
      assert.isUndefined(await lot.open())
    }
    await edit(lot.fixture, lot.batchId, { kind: 'add_part', label: 'Another' })
    await lot.sweep()
    await stands()
    assert.deepEqual(await lot.checkAgain(), ['keep'])
    await stands()
    // Naming the new Part gives it no identifier.
    await lot.draft('A resistor', null)
    await lot.sweep()
    await stands()
  })

  test('asks before Research replaces them, even after Research has read the same one', async (t) => {
    const lot = await movedLot(t)
    await lot.amend(MPN)
    assert.deepEqual(await lot.apply(), ['merged'])
    await lot.settle()
    await lot.decide('new_part')
    await lot.conflict(`${MPN}-T5`)
    const question = (await lot.open())!
    assert.strictEqual(question.kind, 'conflict')
    // The question names it once, though the operator and Research both gave it.
    const [, named] = /the identity so far is ([^.]*)\./.exec(JSON.stringify(question))!
    assert.lengthOf(named!.split(MPN), 2, named)
    assert.deepEqual([...new Set(await lot.mpns())], [MPN])
  })

  /**
   * What an event leaves once its search is done: the operator's identifiers, whether New Part
   * stands or what is asked, and Research's IPN. These are the cells that turn on what InvenTree
   * has or on stored requests; `operator-identity.service.test.ts` has every one.
   */
  const CELLS = [
    ['kept', 'take back', 'Yageo RC0603FR-0710KL | stands | none'],
    ['kept', 'closer', 'Yageo RC0603FR-0710KL | asks conflict | none'],
    ['kept', 'move', 'nobody | asks unresolved | none'],
    ['Research', 'confirm', 'Yageo RC0603FR-0710KL | asks candidates | kept'],
    ['Research', 'give its alias', 'Yageo ALT-10K | clear | none'],
    ['both, kept', 'rename', 'Yageo RC0603FR-0710KL | stands | kept'],
    ['both, kept', 'stale', 'Yageo RC0603FR-0710KL | asks candidates | none'],
    ['both, on the draft', 'move', 'nobody | asks candidates | kept'],
    ['both, on the draft', 'give its alias', 'Yageo ALT-10K | clear | none'],
    [
      'both, on the draft',
      'type',
      'Yageo RC0603FR-0710KL + Shop (9) SHOP-22K | asks candidates | none',
    ],
  ] as const

  test(
    'what an event leaves of a lot’s identifiers, decision and question',
    { timeout: 120_000 },
    async (t) => {
      const leaves = ([holder, event]: (typeof CELLS)[number]) =>
        cleanupScope(async (step) => {
          const lot = await movedLot(step)
          const onDraft = holder.includes('on the draft')
          if (onDraft) {
            await lot.draft('A resistor', MPN)
          } else if (holder === 'Research') {
            await lot.moveAway('Elsewhere')
          }
          const decided = async () => {
            await lot.sweep()
            await lot.settle()
            if ((await lot.now()).state !== 'decided') {
              if (!(await lot.open())) {
                await lot.decideAgain()
              }
              await lot.decide('new_part')
            }
          }
          await decided()
          let read: string | undefined
          if (/^(both|Research)/.test(holder)) {
            read = await lot.amend(MPN, 'Yageo', 'IPN-9', 'ALT-10K')
            assert.deepEqual(await lot.apply(), ['merged'])
            await decided()
          }
          const events = {
            type: () => lot.draft('A resistor', onDraft ? MPN : null, { sku: 'SHOP-22K' }),
            confirm: () => lot.draft('A resistor', MPN),
            'give its alias': () => lot.draft('A resistor', 'ALT-10K'),
            'take back': lot.empty,
            rename: () => lot.draft('Renamed', null),
            move: () => lot.moveAway('Another'),
            closer: async () => {
              await lot.amend(`${MPN}-T5`, 'Yageo')
              await lot.apply()
            },
            stale: () => goesStale(lot.fixture, read!),
          }
          await events[event]()
          await lot.sweep()
          await lot.settle()
          const { state, keys, outcome } = await lot.now()
          const question = await lot.open()
          // Its search is done: decided as New Part still, or clear when InvenTree has none.
          const basis = state === 'decided' ? outcome?.basis : undefined
          const stands = basis?.kind === 'decision' && basis.decision === 'new_part'
          return [
            holder,
            event,
            [
              (await lot.given()).join(' + ') || 'nobody',
              question ? `asks ${question.kind}` : stands ? 'stands' : state,
              JSON.stringify(keys).includes('IPN-9') ? 'kept' : 'none',
            ].join(' | '),
          ]
        }, t)
      // Each has a lot and a database of its own.
      assert.deepEqual(
        await Promise.all(CELLS.map(leaves)),
        CELLS.map((cell) => [...cell]),
      )
    },
  )

  test('a part number Research notes never becomes the operator’s, and the decision stays', async (t) => {
    const lot = await movedLot(t)
    await lot.note({ kind: 'mpn', value: 'NOTE-10K' })
    await lot.settle()
    if (await lot.open()) {
      await lot.decide('new_part')
    }
    await lot.decideAgain()
    await lot.decide('new_part')
    const stands = async () => {
      assert.deepEqual(await lot.given(), [`Yageo ${MPN}`])
      const { state, outcome } = await lot.now()
      assert.strictEqual(state, 'decided')
      assert.deepEqual(outcome?.basis, { kind: 'decision', decision: 'new_part' })
    }
    await stands()
    await lot.draft('A resistor', null)
    await lot.sweep()
    await stands()
    await lot.checkAgain()
    await stands()
  })

  // Random orders of the decisions, edits, moves and Research's outputs that decide whose
  // identifiers the lot has, each settled or not before the next: once it settles, they are the
  // last ones the operator gave it, never Research's, and it asks before it reads a closer one.
  test(
    'in any order, the lot’s identifiers are the last the operator gave it',
    { timeout: process.env.TEST_PROFILE === 'deep' ? 1_800_000 : 300_000 },
    async (t) => {
      const EVENTS = [
        'addStock',
        'newPart',
        'give',
        'giveDrafted',
        'supply',
        'giveBoth',
        'clear',
        'madeUp',
        'empty',
        'move',
        'note',
        'repeat',
        'read',
        'confirm',
        'closer',
        'edit',
        'check',
      ] as const
      type Event = (typeof EVENTS)[number]
      /** Each event, and whether its search settles before the next one. */
      const run = (order: readonly (readonly [Event, boolean])[], all = false) =>
        cleanupScope(async (step) => {
          const lot = await movedLot(step)
          const { fixture, batchId } = lot
          /** What the operator last gave the lot, and whether its draft was ever given one. */
          let own: string | null = MPN
          let sku: string | null = null
          let maker = 'Yageo'
          let given = false
          let repeated = ''
          /** What Research last read, and the IPN only it gave. */
          let reading: { mpn: string; maker: string; ipn: string } | undefined
          let count = 0
          const owned = () => [
            ...(own === null ? [] : [`${maker} ${own}`]),
            ...(sku === null ? [] : [`Shop (9) ${sku}`]),
          ]
          const onDraft = async () => !(await lot.targeted())
          const found = async () =>
            !!reading && JSON.stringify((await lot.now()).keys).includes(reading.ipn)
          /** Whether the operator gives nothing but what Research read. */
          const sameAsRead = () =>
            sku === null && (own === null || (own === reading?.mpn && maker === reading.maker))
          const readAs = async (mpn: string, by: string) => {
            reading = { mpn, maker: by, ipn: `IPN-${count}X` }
            await lot.amend(mpn, by, reading.ipn)
            return lot.apply()
          }
          const settled = async () => {
            await lot.sweep()
            await lot.settle()
          }
          /** Asks the lot's question, if it isn't open, and answers it where it offers this. */
          const decide = async (option: string) => {
            await settled()
            const question = (await lot.open()) ?? (await lot.decideAgain())
            const offered = question.steps.flatMap(({ answer: asked }) =>
              asked.kind === 'choice' ? asked.options.map(({ id }) => id) : [],
            )
            const possible = offered.includes(option)
            await lot.decide(possible ? option : 'new_part')
            return possible
          }
          const steps = {
            addStock: async () => {
              const draft = await onDraft()
              given = (await decide('add_stock_1')) ? false : draft && given
            },
            newPart: async () => {
              const draft = await onDraft()
              await decide('new_part')
              given = draft && given
            },
            give: async () => {
              if (!(await onDraft())) {
                return false
              }
              // Every other one is the MPN InvenTree has, so add stock can be offered again.
              own = count % 2 ? MPN : `RC0603-${count}`
              ;[given, maker, sku] = [true, 'Yageo', null]
              await lot.draft('A resistor', own)
            },
            giveDrafted: async () => {
              if (!(await onDraft())) {
                return false
              }
              own = `NM-${count}`
              ;[given, maker, sku] = [true, `New Maker ${count}`, null]
              await lot.draft('A resistor', own, { by: maker })
            },
            supply: async () => {
              if (!(await onDraft())) {
                return false
              }
              // As above, every other one is InvenTree's.
              sku = count % 2 ? 'SHOP-10K' : `SHOP-${count}`
              ;[given, own] = [true, null]
              await lot.draft('A resistor', null, { sku })
            },
            giveBoth: async () => {
              if (!(await onDraft())) {
                return false
              }
              sku = `SHOP-${count}`
              ;[given, own, maker] = [true, MPN, 'Yageo']
              await lot.draft('A resistor', own, { sku })
            },
            clear: async () => {
              if (!(await onDraft())) {
                return false
              }
              ;[own, sku] = given ? [null, null] : [own, sku]
              await lot.draft('A resistor', null)
            },
            // A made-up SKU is no identifier, so it clears one it replaces and gives none.
            madeUp: async () => {
              if (!(await onDraft())) {
                return false
              }
              ;[own, sku] = given ? [null, null] : [own, sku]
              await lot.draft('A resistor', null, { sku: 'NO-SKU-1A2B3C4D' })
            },
            empty: async () => {
              if (!(await onDraft())) {
                return false
              }
              ;[own, sku] = given ? [null, null] : [own, sku]
              await lot.empty()
            },
            move: async () => {
              await lot.moveAway(`Another ${count}`)
              ;[own, sku, given] = [null, null, false]
            },
            note: async () => {
              if (!(await lot.gate('research')).allowed) {
                return false
              }
              await lot.offerNote({ kind: 'mpn', value: `NOTE-${count}` })
            },
            repeat: async () => {
              if (own === null || !(await lot.gate('research')).allowed) {
                return false
              }
              assert.deepEqual(await readAs(own, maker), ['merged'])
              repeated = owned().join()
            },
            // Research reads one where the operator gave none. It asks first if the draft has a name.
            read: async () => {
              if (owned().length || !(await lot.gate('research')).allowed) {
                return false
              }
              const by = count % 2 ? 'Yageo' : `New Maker ${count}`
              await readAs(`READ-${count}`, by)
            },
            confirm: async () => {
              if (!reading || !(await onDraft())) {
                return false
              }
              ;[given, own, maker, sku] = [true, reading.mpn, reading.maker, null]
              repeated = owned().join()
              await lot.draft('A resistor', own, maker === 'Yageo' ? {} : { by: maker })
            },
            closer: async () => {
              const from = own === null ? reading : { mpn: own, maker }
              // TODO(#1831): once repeated, a drafted maker's MPN is replaced with no question.
              const unprotected = maker !== 'Yageo' && repeated === owned().join()
              const known = own === null ? await found() : !unprotected
              if (!from || !known || !(await lot.gate('research')).allowed) {
                return false
              }
              await lot.amend(`${from.mpn}-T5`, from.maker)
              const asks = own !== null || sku !== null
              assert.deepEqual(await lot.apply(), [asks ? 'question' : 'merged'])
            },
            edit: () => edit(fixture, batchId, { kind: 'add_part', label: `Unrelated ${count}` }),
            // A conflict Research opened waits for its answer, not for another search.
            check: async () => {
              if ((await lot.open())?.kind !== 'conflict') {
                await lot.checkAgain()
              }
            },
          }
          for (const [name, settles] of [...order, ['edit', true] as const]) {
            count += 1
            const before = owned().join()
            const held = sameAsRead() && (await lot.now()).state !== 'searching' && (await found())
            const acted = await steps[name]()
            assert.isFalse(all && acted === false, `${count}: ${name} did nothing`)
            if (!settles) {
              // The next event finds this one's search still to run.
              if (owned().join() !== before) {
                assert.strictEqual((await lot.now()).state, 'searching', `${count}: ${name}`)
              }
              continue
            }
            await settled()
            assert.deepEqual(await lot.given(), owned(), `${count}: ${name}`)
            // Who gives an identifier can change, and what Research found stays.
            if (held && sameAsRead() && ['confirm', 'clear', 'empty', 'move'].includes(name)) {
              assert.isTrue(await found(), `${count}: ${name} lost what Research found`)
            }
            assert.deepEqual(await lot.sweep(), [], `${count}: searched again after ${name}`)
          }
        }, t)
      // Orders chance seldom gives. `operator-identity.service.sequence.test.ts` has more, and many
      // more random ones: these need the stored requests, notes and searches still to run.
      const orders = [
        [['edit', 'clear', 'addStock', 'newPart', 'edit'], true],
        [['give', 'clear', 'edit', 'give', 'addStock', 'note', 'newPart', 'check'], true],
        [['give', 'clear', 'newPart', 'check', 'edit'], false],
        [['give', 'giveDrafted', 'clear', 'give', 'empty', 'edit'], false],
        [['supply', 'empty', 'newPart', 'note'], true],
        [['move', 'newPart', 'read', 'newPart', 'confirm', 'empty', 'closer'], true],
      ] as [Event[], boolean][]
      const pinned = ([order, settles]: (typeof orders)[number]) =>
        testStep(t, order.join(', '), () =>
          run(
            order.map((name) => [name, settles]),
            true,
          ),
        )
      await Promise.all(orders.map(pinned))
      await check(
        'intake/operator-identifiers',
        'one lot',
        [
          fc.array(fc.tuple(fc.constantFrom(...EVENTS), fc.constantFrom(true, true, false)), {
            minLength: 4,
            maxLength: 10,
          }),
        ],
        (order) => run(order),
      )
    },
  )
})
