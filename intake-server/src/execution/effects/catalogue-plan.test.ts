import { canonical } from '@invimport/contracts/json'
import { assert, describe, test } from 'vitest'
import {
  cataloguePlan,
  draftBindings,
  DRAFTED_SPEC,
  DRAFTS,
  draftReference,
  partBinding,
  SMALL,
} from '#test/support/catalogue-plan.ts'
import { id } from '#test/support/effects-run-plan.ts'
import { SUPPLIER, suppliedSpec, supplierBinding } from '#test/support/new-supplier.ts'
import { sha256 } from '#/digest.ts'
import { companyCreateKey } from './effects-keys.ts'
import {
  catalogueCreateKey,
  catalogueCreates,
  catalogueRecordKey,
  catalogueTarget,
  orderedCatalogue,
  partCatalogueKeys,
  partDraftIds,
  plannedReference,
  referencePk,
  resolvedPartSpec,
  type CatalogueBinding,
} from './catalogue-plan.ts'

const PRIOR = { runId: id(901), intentId: id(902), pk: '610' }
const part = partBinding(DRAFTED_SPEC)
const order = (records: Parameters<typeof draftBindings>[0] = {}, parts = [part]) =>
  orderedCatalogue(parts, draftBindings(records)).map(({ draftId }) => draftId)
const named = (...names: (keyof typeof DRAFTS)[]) => names.map((name) => DRAFTS[name].draftId)

describe('catalogue-plan', () => {
  test('drafts are ordered so each comes after the ones it names', () => {
    assert.deepEqual(
      order(),
      named(
        'memory',
        'eprom',
        'resistance',
        'resistanceLink',
        'grade',
        'gradeLink',
        'existingLink',
        'acme',
      ),
    )
  })

  test('a draft an earlier run made is kept, and what only it named is left out', () => {
    assert.deepEqual(
      order({ priors: { eprom: PRIOR, gradeLink: PRIOR } }),
      named('eprom', 'resistance', 'resistanceLink', 'grade', 'gradeLink', 'existingLink', 'acme'),
    )
  })

  test('a Part an earlier run made needs only its category', () => {
    const made = partBinding(DRAFTED_SPEC, PRIOR)
    assert.deepEqual(partDraftIds(made), [DRAFTS.eprom.draftId])
    assert.deepEqual(order({}, [made]), named('memory', 'eprom'))
    assert.deepEqual(order({}, [made, part]), order())
  })

  test('a missing draft, or categories inside each other, make no plan', () => {
    assert.throws(() => orderedCatalogue([part], new Map()), 'catalogue_draft_missing')
    const drafts = {
      memory: {
        ...DRAFTS.memory,
        spec: { name: 'Memory', parent: { draftId: DRAFTS.eprom.draftId } },
      },
    }
    assert.throws(() => order({ drafts }), 'catalogue_draft_missing')
  })

  test('each create names a record by PK, or by the create that will make it', () => {
    const { plan, keys } = cataloguePlan({ priors: { grade: PRIOR } })
    const creates = catalogueCreates(plan.catalogue!)
    const of = (key: string) => creates.find(({ operationKey }) => operationKey === key)!

    assert.deepInclude(of(keys.memory), {
      kind: 'create_category',
      partSubjectId: DRAFTS.memory.draftId,
      dependencies: [],
      input: { name: 'Memory', parent: '81' },
    })
    assert.deepInclude(of(keys.eprom), {
      dependencies: [keys.memory],
      input: { name: 'EPROM', parent_operation_key: keys.memory },
    })
    assert.deepInclude(of(keys.resistance), {
      kind: 'create_template',
      input: {
        name: 'Pull-up',
        units: 'ohm',
        checkbox: 'false',
        choice_count: '0',
        choices_sha256: sha256(canonical([])).toString('hex'),
      },
    })
    assert.deepInclude(of(keys.gradeLink), {
      kind: 'create_category_link',
      dependencies: [keys.eprom],
      input: { category_operation_key: keys.eprom, template: PRIOR.pk },
    })
    assert.deepInclude(of(keys.acme), {
      kind: 'create_manufacturer',
      input: { name: 'Acme', is_manufacturer: 'true', is_supplier: 'false' },
    })
    assert.isUndefined(of(keys.grade), 'an earlier run made it')
  })

  test('a category at the top level has an empty parent', () => {
    const memory = { ...DRAFTS.memory, spec: { name: 'Memory', parent: null } }
    const { plan } = cataloguePlan({ ...SMALL.memory, drafts: { memory } })
    assert.deepEqual(catalogueCreates(plan.catalogue!)[0]!.input, { name: 'Memory', parent: '' })
  })

  test('a Part waits for every record its spec names and this run makes', () => {
    const catalogue = [...draftBindings({ priors: { acme: PRIOR } }).values()]
    const { keys } = cataloguePlan()
    assert.deepEqual(partCatalogueKeys(part, catalogue, []), [
      keys.eprom,
      keys.resistance,
      keys.resistanceLink,
      keys.grade,
      keys.gradeLink,
      keys.existingLink,
    ])
  })

  test('a Part waits for its new supplier too, unless an earlier run made that', () => {
    const supplied = partBinding(suppliedSpec())
    const keys = (companies = [supplierBinding()]) => partCatalogueKeys(supplied, [], companies)
    assert.deepEqual(keys(), [companyCreateKey(SUPPLIER.draftId)])
    assert.isEmpty(keys([supplierBinding({ prior: PRIOR })]))
    assert.throws(() => keys([]), 'catalogue_draft_missing')
    // A Part an earlier run made has its supplier part already.
    assert.isEmpty(partCatalogueKeys(partBinding(suppliedSpec(), PRIOR), [], []))
  })

  test('a reference has the PK it names, its earlier run’s, or its create’s', () => {
    const catalogue = [...draftBindings({ priors: { acme: PRIOR } }).values()]
    const memory = { draftId: DRAFTS.memory.draftId }
    const none = () => null
    assert.strictEqual(referencePk(catalogue, { pk: '81' }, none), '81')
    assert.strictEqual(referencePk(catalogue, { draftId: DRAFTS.acme.draftId }, none), PRIOR.pk)
    assert.isNull(referencePk(catalogue, memory, none))
    assert.strictEqual(
      referencePk(catalogue, memory, (key) =>
        key === catalogueCreateKey(DRAFTS.memory) ? '611' : null,
      ),
      '611',
    )
    assert.throws(() => catalogueTarget([], memory), 'catalogue_draft_missing')
  })

  test('a plan holds a reference without the observation it came from', () => {
    assert.isNull(plannedReference(null))
    assert.deepEqual(plannedReference(draftReference(DRAFTS.memory)), {
      draftId: DRAFTS.memory.draftId,
    })
    assert.deepEqual(plannedReference(DRAFTED_SPEC.parameters[2]!.template as { pk: string }), {
      pk: '11',
    })
  })

  test('records InvenTree would hold as one have one key', () => {
    const catalogue = [...draftBindings({ priors: { memory: PRIOR } }).values()]
    const key = (record: object) => catalogueRecordKey(catalogue, record as CatalogueBinding)
    const { memory, eprom, grade, acme, existingLink } = DRAFTS

    // Its parent became PRIOR's record, so it is that category's child by either name.
    assert.strictEqual(key(eprom), key({ ...memory, spec: { name: 'EPROM', parent: PRIOR_REF } }))
    assert.notStrictEqual(key(eprom), key({ ...eprom, spec: { ...eprom.spec, name: 'Eprom' } }))
    assert.notStrictEqual(key(eprom), key({ ...eprom, spec: { name: 'EPROM', parent: null } }))
    assert.strictEqual(key(grade), key({ ...grade, spec: { ...grade.spec, name: 'GRADE' } }))
    assert.notStrictEqual(key(acme), key({ ...acme, spec: { name: 'ACME' } }))
    assert.notStrictEqual(key(existingLink), key(DRAFTS.gradeLink))
  })

  test('a Part’s spec takes the PK each draft became, or is not ready', () => {
    const made = resolvedPartSpec(DRAFTED_SPEC, id(3), (draftId) =>
      String(Number(draftId.slice(-3))),
    )
    assert.deepEqual(made?.category, {
      observation_id: DRAFTS.eprom.draftId,
      target_context_id: id(3),
      model: 'category',
      pk: '802',
    })
    assert.deepEqual(
      made?.parameters.map((item) => [item.template.pk, item.category_mapping.pk]),
      [
        ['803', '805'],
        ['804', '806'],
        ['11', '807'],
      ],
    )
    assert.strictEqual(made?.manufacturer?.company.pk, '808')
    assert.isNull(
      resolvedPartSpec(DRAFTED_SPEC, id(3), (draftId) =>
        draftId === DRAFTS.gradeLink.draftId ? null : '1',
      ),
    )
  })
})

const PRIOR_REF = { pk: PRIOR.pk }
