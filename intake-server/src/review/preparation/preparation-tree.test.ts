import { SUPPLIER, suppliedPlan } from '#test/support/new-supplier.ts'
import { assert, test, describe } from 'vitest'
import {
  validate,
  type ManualPreviewDto,
  type InventoryPartSpecDto,
  type ManualStockDetailsDto,
} from '@invimport/contracts'
import { accountsForPlan, preparationTree } from './preparation-tree.ts'
import type { ExecutablePlan } from '#/execution/media-plan.ts'
import {
  logicalEffectKey,
  partEffects,
  locationCreateKey,
} from '#/execution/effects/effects-plan.ts'
import { stockSteps } from '#/execution/effects/stock-steps.ts'
import {
  gapsFillKey,
  stageEffects,
  type GapsFill,
  type PartImageBinding,
} from '#/execution/effects/stage-effects-scope.ts'

describe('preparation-tree', () => {
  const context = '0c6f9a52-4e1d-4c1a-9f65-1a2b3c4d5e03'
  const id = (n: number) => `0c6f9a52-4e1d-4c1a-9f65-${n.toString(16).padStart(12, '0')}`
  const ref = <M extends string>(n: number, model: M, pk: string) => ({
    observation_id: id(n),
    target_context_id: context,
    model,
    pk,
  })
  const labels = new Map([
    [id(901), 'Resistors'],
    [id(903), 'Resistance'],
    [id(909), 'Yageo'],
    [id(910), 'DigiKey'],
  ])
  const label = (observationId: string) => labels.get(observationId)

  const lotA = id(101)
  const lotB = id(102)
  const subject = id(10)
  const spec: InventoryPartSpecDto = {
    name: 'Carbon film resistor',
    category: ref(901, 'category', '81'),
    parameters: [
      {
        template: ref(903, 'parameter_template', '201'),
        category_mapping: ref(905, 'category_parameter', '301'),
        value: '4.7 kΩ',
      },
    ],
    manufacturer: { company: ref(909, 'company', '12'), mpn: 'CF-47' },
    supplier: { company: ref(910, 'company', '13'), sku: 'S-47' },
    tags: [],
  }

  const header = {
    deploymentId: id(1),
    targetId: id(2),
    contextId: context,
    epoch: id(3),
    continuity: 'owned-test',
    sourceId: id(4),
    originalSourceKey: id(4),
  }

  function stockEffect(lot: string, extra: object) {
    return {
      lot_id: lot,
      lot_label: lot === lotA ? 'Lot A' : 'Lot B',
      part_label: 'Existing resistor',
      quantity: lot === lotA ? '10' : '5',
      location_label: 'Bin 43',
      location_id: '43',
      contribution_key: id(200),
      barcode: 'bi1:x:y',
      ...extra,
    }
  }

  function preview(effects: object[], extra: object = {}) {
    return {
      id: id(50),
      batch_id: id(51),
      selected_lot_ids: effects.map((effect) => (effect as { lot_id: string }).lot_id),
      remaining_lot_ids: [],
      plan_sha256: 'a'.repeat(64),
      review_fingerprint: 'b'.repeat(64),
      target_revision: '1',
      capability: 'owned-fake-stock/1',
      effects,
      ...extra,
    } as unknown as ManualPreviewDto
  }

  const shape = (nodes: ReturnType<typeof preparationTree>) =>
    nodes?.map((node) => [node.kind, node.label, node.state, node.parent_key, node.location_key])

  test('a stock plan places each stock item under its existing Part and location', () => {
    const plan = {
      ...header,
      version: 'bench-stock-plan/1',
      build: 'bench-stock/1',
      capability: 'owned-fake-stock/1',
      operations: [
        {
          operationKey: lotA,
          contributionKey: id(200),
          part: '29',
          location: '43',
          quantity: '10',
          barcode: 'x',
        },
        {
          operationKey: lotB,
          contributionKey: id(201),
          part: '29',
          location: null,
          quantity: '5',
          barcode: 'y',
        },
      ],
    } as unknown as ExecutablePlan
    const nodes = preparationTree(
      plan,
      preview([
        stockEffect(lotA, { part_id: '29' }),
        stockEffect(lotB, { part_id: '29', location_id: null, location_label: 'No location' }),
      ]),
      label,
    )
    assert.deepEqual(shape(nodes), [
      ['location', 'Bin 43', 'exists', null, null],
      ['part', 'Existing resistor', 'exists', null, null],
      ['stock_item', 'Lot A · 10', 'new', 'part:pk:29', 'location:43'],
      ['stock_item', 'Lot B · 5', 'new', 'part:pk:29', null],
    ])
    assert.strictEqual(nodes?.find((node) => node.kind === 'stock_item')?.lot_id, lotA)
    validate('PreparationTree', {
      preparation_id: id(50),
      plan_version: plan.version,
      nodes,
      complete: accountsForPlan(plan, nodes),
    })
    assert.strictEqual(accountsForPlan(plan, nodes), true)
  })

  function effectsPlan(version: 'bench-effects-plan/1' | 'bench-effects-plan/2', prior = false) {
    const binding = {
      subjectId: subject,
      spec,
      specDigest: 'c'.repeat(64),
      prior: prior ? { runId: id(60), intentId: id(61), pk: '77' } : null,
    }
    const draft = id(30)
    return {
      ...header,
      version,
      build: version === 'bench-effects-plan/1' ? 'bench-effects/1' : 'bench-effects/2',
      capability:
        version === 'bench-effects-plan/1' ? 'owned-fake-effects/1' : 'owned-fake-effects/2',
      mediaConfigured: false,
      manifestDigest: 'd'.repeat(64),
      parts: [binding],
      partAttachments: [],
      effects: partEffects(binding),
      operations: [
        {
          operationKey: lotA,
          contributionKey: id(200),
          part: null,
          partOperationKey: logicalEffectKey(subject, 'create_part'),
          location: version === 'bench-effects-plan/1' ? '43' : null,
          ...(version === 'bench-effects-plan/2'
            ? { locationOperationKey: locationCreateKey(draft) }
            : {}),
          quantity: '10',
          barcode: 'x',
        },
      ],
      evidence: [],
      attachments: [],
      mediaInputsDigest: 'e'.repeat(64),
      ...(version === 'bench-effects-plan/2'
        ? {
            locations: [
              {
                draftId: draft,
                spec: { name: 'Shelf B', description: '', parent: null },
                specDigest: 'f'.repeat(64),
                prior: null,
              },
            ],
            companies: [
              {
                draftId: id(31),
                spec: { name: 'New Supply Co', description: '', isManufacturer: false, logo: null },
                specDigest: 'f'.repeat(64),
                prior: null,
              },
            ],
          }
        : {}),
    } as unknown as ExecutablePlan
  }

  const newPartEffect = (extra: object = {}) =>
    stockEffect(lotA, {
      part_id: null,
      part_operation_key: logicalEffectKey(subject, 'create_part'),
      part_label: 'Carbon film resistor',
      ...extra,
    })

  test('an effects plan nests a new Part and its records under its category', () => {
    const plan = effectsPlan('bench-effects-plan/1')
    const nodes = preparationTree(plan, preview([newPartEffect()]), label)
    const part = `part:${subject}`
    assert.deepEqual(shape(nodes), [
      ['category', 'Resistors', 'exists', null, null],
      ['company', 'Yageo', 'exists', null, null],
      ['company', 'DigiKey', 'exists', null, null],
      ['location', 'Bin 43', 'exists', null, null],
      ['part', 'Carbon film resistor', 'new', 'category:81', null],
      ['parameter', 'Resistance: 4.7 kΩ', 'new', part, null],
      ['manufacturer_part', 'CF-47 · Yageo', 'new', part, null],
      ['supplier_part', 'S-47 · DigiKey', 'new', part, null],
      ['stock_item', 'Lot A · 10', 'new', part, 'location:43'],
    ])
    assert.ok(
      nodes
        ?.filter((node) => node.parent_key === part)
        .every((node) => node.part_subject_id === subject),
    )
    validate('PreparationTree', {
      preparation_id: id(50),
      plan_version: plan.version,
      nodes,
      complete: accountsForPlan(plan, nodes),
    })
    assert.strictEqual(accountsForPlan(plan, nodes), true)
  })

  test('a /2 plan lists the new location and company it creates', () => {
    const plan = effectsPlan('bench-effects-plan/2')
    const draft = id(30)
    const nodes = preparationTree(
      plan,
      preview([
        newPartEffect({
          location_id: null,
          location_label: 'Shelf B (new location)',
          location_operation_key: locationCreateKey(draft),
        }),
      ]),
      label,
    )
    assert.deepEqual(
      nodes
        ?.filter(
          (node) => node.state === 'new' && (node.kind === 'location' || node.kind === 'company'),
        )
        .map((node) => [node.kind, node.label, node.key]),
      [
        ['company', 'New Supply Co', `company:new:${id(31)}`],
        ['location', 'Shelf B', `location:new:${draft}`],
      ],
    )
    assert.strictEqual(
      nodes?.find((node) => node.kind === 'stock_item')?.location_key,
      `location:new:${draft}`,
    )
  })

  test('a Part created by an earlier run, and its records, already exist', () => {
    const nodes = preparationTree(
      effectsPlan('bench-effects-plan/1', true),
      preview([newPartEffect()]),
      label,
    )
    assert.deepEqual(
      nodes
        ?.filter((node) => node.parent_key === `part:${subject}` || node.kind === 'part')
        .map((node) => [node.kind, node.state]),
      [
        ['part', 'exists'],
        ['parameter', 'exists'],
        ['manufacturer_part', 'exists'],
        ['supplier_part', 'exists'],
        ['stock_item', 'new'],
      ],
    )
  })

  test('a media plan places each stock attachment under its stock item', () => {
    const plan = {
      ...header,
      version: 'bench-media-plan/1',
      build: 'bench-media/1',
      capability: 'owned-fake-media/1',
      operations: [
        {
          operationKey: lotA,
          contributionKey: id(200),
          part: '29',
          location: '43',
          quantity: '10',
          barcode: 'x',
        },
      ],
      attachments: [
        { artifactKey: id(70), stockOperationKey: lotA, destination: 'stock_attachment' },
      ],
      evidence: [],
      mediaInputsDigest: 'e'.repeat(64),
    } as unknown as ExecutablePlan
    const nodes = preparationTree(
      plan,
      preview([stockEffect(lotA, { part_id: '29' })], {
        capability: 'owned-fake-media/1',
        attachments: [
          {
            artifact_key: id(70),
            lot_id: lotA,
            lot_label: 'Lot A',
            evidence_label: 'Bag photo',
            destination: 'stock_attachment',
          },
        ],
      }),
      label,
    )
    assert.deepEqual(shape(nodes)?.at(-1), [
      'attachment',
      'Bag photo',
      'new',
      `stock:${lotA}`,
      null,
    ])
  })

  test('names fall back to the primary key when no observation is retained', () => {
    const nodes = preparationTree(
      effectsPlan('bench-effects-plan/1'),
      preview([newPartEffect()]),
      () => undefined,
    )
    assert.strictEqual(nodes?.[0].label, 'Category 81')
  })

  test('an unknown plan version gives no tree', () => {
    const plan = { ...header, version: 'bench-future-plan/9' } as unknown as ExecutablePlan
    assert.strictEqual(
      preparationTree(plan, preview([stockEffect(lotA, { part_id: '29' })]), label),
      null,
    )
  })

  test('a new record carries what else it sets, and a long name is cut without splitting a character', () => {
    const plan = effectsPlan('bench-effects-plan/2') as unknown as {
      parts: { spec: InventoryPartSpecDto }[]
      locations: { spec: { description: string; parent: string | null } }[]
    }
    plan.parts[0].spec = {
      ...spec,
      name: `${'Ω'.repeat(511)}😀😀`,
      description: 'Through-hole',
      tags: ['SMD', '0603'],
    }
    plan.locations[0].spec = { ...plan.locations[0].spec, description: 'Top shelf', parent: '43' }
    const nodes = preparationTree(
      plan as unknown as ExecutablePlan,
      preview([newPartEffect()]),
      label,
    )
    const part = nodes?.find((node) => node.kind === 'part')
    assert.strictEqual(part?.detail, 'Through-hole · Tags: SMD, 0603')
    assert.strictEqual(Array.from(part!.label).length, 512)
    assert.ok(part!.label.endsWith('😀'))
    assert.strictEqual(
      nodes?.find((node) => node.key === `location:new:${id(30)}`)?.detail,
      'Top shelf · Inside location 43',
    )
    assert.strictEqual(nodes?.find((node) => node.key === `company:new:${id(31)}`)?.detail, null)
    assert.strictEqual(nodes?.find((node) => node.kind === 'stock_item')?.detail, null)
  })

  test('a new supplier a Part names is shown once as new, and as existing once made', () => {
    const suppliers = (fields?: Parameters<typeof suppliedPlan>[0]) => {
      const { plan, keys } = suppliedPlan(fields)
      const [created, other] = plan.operations.map(({ operationKey }) => operationKey)
      const effects = [
        stockEffect(created!, { part_id: null, part_operation_key: keys.createPart }),
        stockEffect(other!, { part_id: '144' }),
      ]
      const nodes = preparationTree(plan, preview(effects), label)!
      assert.isTrue(accountsForPlan(plan, nodes))
      assert.isTrue(nodes.some((node) => node.label.includes('SKU-1 · Rockby')))
      return nodes
        .filter((node) => node.label === 'Rockby')
        .map(({ key, kind, state, detail }) => [key, kind, state, detail])
    }
    assert.deepEqual(suppliers(), [
      [`company:new:${SUPPLIER.draftId}`, 'company', 'new', 'Surplus parts'],
    ])
    const prior = { runId: id(60), intentId: id(61), pk: '91' }
    assert.deepEqual(suppliers({ onlyForParts: true, prior }), [
      ['company:91', 'company', 'exists', null],
    ])
  })

  test('a location and company made by an earlier run appear once, by their pk', () => {
    const plan = effectsPlan('bench-effects-plan/2') as unknown as {
      operations: { location: string | null; locationOperationKey?: string | null }[]
      locations: { prior: object | null }[]
      companies: { prior: object | null }[]
    }
    plan.locations[0].prior = { runId: id(60), intentId: id(61), pk: '88' }
    plan.companies[0].prior = { runId: id(60), intentId: id(62), pk: '91' }
    plan.operations[0].location = '88'
    plan.operations[0].locationOperationKey = null
    const nodes = preparationTree(
      plan as unknown as ExecutablePlan,
      preview([newPartEffect({ location_id: '88', location_label: 'Shelf B' })]),
      label,
    )
    assert.deepEqual(
      nodes?.filter((node) => node.kind === 'location').map((node) => [node.key, node.state]),
      [['location:88', 'exists']],
    )
    assert.deepEqual(
      nodes
        ?.filter((node) => node.key.startsWith('company:9') || node.key.startsWith('company:new'))
        .map((node) => [node.key, node.state]),
      [['company:91', 'exists']],
    )
    assert.strictEqual(
      nodes?.find((node) => node.kind === 'stock_item')?.location_key,
      'location:88',
    )
  })

  test('an unticked lot stays in the tree under its Part, with the reason it is left out', () => {
    const plan = effectsPlan('bench-effects-plan/1')
    const nodes = preparationTree(plan, preview([newPartEffect()]), label, [
      { lot_id: lotB, label: 'Lot B', reason: 'Changed since review', part_subject_id: subject },
      { lot_id: id(103), label: 'Lot C', reason: 'Needs review', part_subject_id: id(11) },
    ])
    const left = nodes?.filter((node) => node.state === 'not_ticked')
    assert.deepEqual(
      left?.map((node) => [node.kind, node.label, node.detail, node.parent_key, node.lot_id]),
      [
        ['stock_item', 'Lot B', 'Changed since review', `part:${subject}`, lotB],
        // A Part the tree does not hold leaves the lot at the top.
        ['stock_item', 'Lot C', 'Needs review', null, id(103)],
      ],
    )
    validate('PreparationTree', {
      preparation_id: id(50),
      plan_version: plan.version,
      nodes,
      complete: accountsForPlan(plan, nodes),
    })
    assert.strictEqual(accountsForPlan(plan, nodes), true)
  })

  test('an existing Part that gains a file is an update, naming the field it changes', () => {
    const plan = effectsPlan('bench-effects-plan/1', true)
    const attachment = {
      artifact_key: id(70),
      part_subject_id: subject,
      part_label: 'Carbon film resistor',
      destination: 'part_attachment',
      prior_run_id: null,
      prior_remote_pk: null,
      part_id: '77',
      media_type: 'image/png',
      evidence_id: id(81),
      version_id: id(80),
    }
    const nodes = preparationTree(
      plan,
      preview([newPartEffect()], { part_attachments: [attachment] }),
      label,
      [],
      names,
    )
    const file = nodes?.find((node) => node.key === `attachment:${id(70)}`)
    assert.strictEqual(file?.label, 'Image · Crystal crop')
    const part = nodes?.find((node) => node.key === `part:${subject}`)
    assert.strictEqual(part?.state, 'update')
    assert.deepEqual(part?.changes, [{ field: 'Image', before: null, after: 'Crystal crop' }])
    // An attachment an earlier run already added changes nothing.
    const again = preparationTree(
      plan,
      preview([newPartEffect()], { part_attachments: [{ ...attachment, prior_remote_pk: '900' }] }),
      label,
    )
    assert.strictEqual(again?.find((node) => node.key === `part:${subject}`)?.state, 'exists')
    assert.strictEqual(again?.find((node) => node.key === `part:${subject}`)?.changes, undefined)
  })

  const evidence = (n: number, mediaType: string) => ({
    versionId: id(n),
    evidenceId: id(n + 1),
    blobDigest: 'a'.repeat(64),
    byteSize: '100',
    mediaType,
    kind: 'derived',
    originalVersionId: id(n + 2),
    originalDigest: 'b'.repeat(64),
    recipeDigest: 'c'.repeat(64),
  })

  /** A `/3` plan: a new Part with its image, and an existing Part 29 filled and given an image. */
  function stagePlan() {
    const base = effectsPlan('bench-effects-plan/2') as unknown as Record<string, unknown>
    const createKey = logicalEffectKey(subject, 'create_part')
    const fillSubject = id(11)
    const partImages = [
      {
        partSubjectId: subject,
        part: null,
        partOperationKey: createKey,
        version: evidence(80, 'image/png'),
        expected: { image: null },
      },
      {
        partSubjectId: fillSubject,
        part: '29',
        partOperationKey: null,
        version: evidence(84, 'image/jpeg'),
        expected: { image: null },
      },
    ]
    const gapsFills = [
      {
        kind: 'datasheet',
        partSubjectId: fillSubject,
        part: '29',
        artifactKey: id(90),
        version: evidence(86, 'application/pdf'),
        expected: { datasheet: null },
      },
      {
        kind: 'parameter',
        partSubjectId: fillSubject,
        part: '29',
        template: '202',
        value: '32 KB',
        expected: { row: null },
      },
      {
        kind: 'parameter',
        partSubjectId: fillSubject,
        part: '29',
        template: '203',
        value: '2 KB',
        expected: { row: '501', data: '' },
      },
    ]
    return {
      ...base,
      version: 'bench-effects-plan/3',
      build: 'bench-effects/3',
      capability: 'owned-fake-effects/3',
      effects: [
        ...(base.effects as object[]),
        ...stageEffects(
          partImages as unknown as PartImageBinding[],
          gapsFills as unknown as GapsFill[],
        ),
      ],
      operations: [
        ...(base.operations as object[]),
        {
          operationKey: lotB,
          contributionKey: id(201),
          part: '29',
          partOperationKey: null,
          location: '43',
          locationOperationKey: null,
          quantity: '5',
          barcode: 'y',
        },
      ],
      attachments: [
        { artifactKey: id(71), stockOperationKey: lotB, destination: 'stock_attachment' },
        { artifactKey: id(72), stockOperationKey: lotB, destination: 'stock_attachment' },
      ],
      partImages,
      gapsFills,
    } as unknown as ExecutablePlan
  }

  const stagePreview = () =>
    preview(
      [
        newPartEffect({
          location_id: null,
          location_label: 'Shelf B (new location)',
          location_operation_key: locationCreateKey(id(30)),
        }),
        stockEffect(lotB, { part_id: '29', part_label: 'MCU-0012' }),
      ],
      {
        capability: 'owned-fake-effects/3',
        attachments: [id(71), id(72)].map((key, index) => ({
          artifact_key: key,
          lot_id: lotB,
          lot_label: 'Lot B',
          evidence_label: `Tube photo ${index + 1}`,
          destination: 'stock_attachment',
        })),
      },
    )

  const names = {
    evidence: (evidenceId: string) =>
      ({ [id(81)]: 'Crystal crop', [id(85)]: 'Tube label', [id(87)]: 'mcu.pdf' })[evidenceId],
    pages: (versionId: string) => (versionId === id(86) ? 'pages 3–5' : undefined),
    template: (pk: string) => ({ '202': 'Flash' })[pk],
  }

  test('a /3 plan shows every Part image, gaps fill and stock attachment with where it goes', () => {
    const plan = stagePlan()
    const nodes = preparationTree(plan, stagePreview(), label, [], names)
    const fill = (key: string) => nodes?.find((node) => node.key === key)
    const created = `part:${subject}`
    const existing = 'part:pk:29'
    assert.deepEqual(
      nodes
        ?.filter((node) =>
          ['part_image', 'datasheet', 'parameter_fill'].includes(node.key.split(':')[0]),
        )
        .map((node) => [node.kind, node.label, node.state, node.parent_key]),
      [
        ['attachment', 'Part image · Crystal crop', 'new', created],
        ['attachment', 'Part image · Tube label', 'new', existing],
        ['attachment', 'Datasheet · mcu.pdf · pages 3–5', 'new', existing],
        ['parameter', 'Flash: 32 KB', 'new', existing],
        ['parameter', 'Parameter 203', 'update', existing],
      ],
    )
    assert.deepEqual(
      nodes
        ?.filter((node) => node.parent_key === `stock:${lotB}`)
        .map((node) => [node.kind, node.label]),
      [
        ['attachment', 'Tube photo 1'],
        ['attachment', 'Tube photo 2'],
      ],
    )
    // The existing Part is an update naming each field it gains; an empty row's fill says so.
    assert.strictEqual(fill(existing)?.state, 'update')
    assert.deepEqual(fill(existing)?.changes, [
      { field: 'Image', before: null, after: 'Tube label' },
      { field: 'Datasheet', before: null, after: 'mcu.pdf · pages 3–5' },
      { field: 'Flash', before: null, after: '32 KB' },
    ])
    assert.deepEqual(
      fill(
        `parameter_fill:${gapsFillKey((plan as unknown as { gapsFills: GapsFill[] }).gapsFills[2])}`,
      )?.changes,
      [{ field: 'Parameter 203', before: null, after: '2 KB' }],
    )
    assert.strictEqual(fill(created)?.state, 'new')
    assert.strictEqual(accountsForPlan(plan, nodes), true)
    validate('PreparationTree', {
      preparation_id: id(50),
      plan_version: plan.version,
      nodes,
      complete: true,
    })
  })

  test('a plan whose effects the tree cannot all show is not accounted for', () => {
    const plan = stagePlan() as unknown as { effects: { kind: string; operationKey: string }[] }
    const shown = preparationTree(
      plan as unknown as ExecutablePlan,
      stagePreview(),
      label,
      [],
      names,
    )
    assert.strictEqual(accountsForPlan(plan as unknown as ExecutablePlan, shown), true)
    // An effect kind the tree does not know, or one with no node, leaves the plan unaccounted for.
    const unknown = {
      ...plan,
      effects: [...plan.effects, { kind: 'part_update', operationKey: id(99), input: {} }],
    } as unknown as ExecutablePlan
    assert.strictEqual(
      accountsForPlan(unknown, preparationTree(unknown, stagePreview(), label, [], names)),
      false,
    )
    const missing = shown!.filter((node) => !node.key.startsWith('datasheet:'))
    assert.strictEqual(accountsForPlan(plan as unknown as ExecutablePlan, missing), false)
    assert.strictEqual(accountsForPlan(plan as unknown as ExecutablePlan, null), false)
    // Earlier plans are accounted for by the records they already show.
    const earlier = effectsPlan('bench-effects-plan/2')
    assert.strictEqual(
      accountsForPlan(
        earlier,
        preparationTree(
          earlier,
          preview([
            newPartEffect({
              location_id: null,
              location_label: 'Shelf B (new location)',
              location_operation_key: locationCreateKey(id(30)),
            }),
          ]),
          label,
        ),
      ),
      true,
    )
  })

  test('a /5 stock item shows its details, and counts as shown only with exactly the plan’s', () => {
    const line = (details: object, tags: string[]) => {
      const plan = effectsPlan('bench-effects-plan/2') as unknown as {
        operations: object[]
        effects: object[]
      }
      const operations = [{ ...plan.operations[0], details, tags }]
      const steps = stockSteps(operations as never, [])
      return {
        ...plan,
        version: 'bench-effects-plan/5',
        operations,
        effects: [...plan.effects, ...steps],
      } as unknown as ExecutablePlan
    }
    const plan = line({ batch: '9402', status: '55' }, ['NOS'])
    const details: ManualStockDetailsDto = {
      batch: '9402',
      condition: 'damaged',
      tags: ['NOS'],
      not_set: ['price'],
    }
    const tree = (stock_details?: ManualStockDetailsDto) =>
      preparationTree(
        plan,
        preview([
          newPartEffect({
            location_id: null,
            location_operation_key: locationCreateKey(id(30)),
            ...(stock_details ? { stock_details } : {}),
          }),
        ]),
        label,
      )
    const nodes = tree(details)

    assert.deepEqual(nodes?.find((node) => node.kind === 'stock_item')?.stock_details, details)
    validate('PreparationTree', {
      preparation_id: id(50),
      plan_version: plan.version,
      nodes,
      complete: accountsForPlan(plan, nodes),
    })
    assert.isTrue(accountsForPlan(plan, nodes))

    const others: (ManualStockDetailsDto | undefined)[] = [
      undefined,
      { ...details, batch: '9403' },
      { ...details, tags: ['NOS', 'extra'] },
      { batch: '9402', condition: 'damaged' },
      { ...details, notes: 'Bent lead' },
    ]
    for (const shown of others) {
      assert.isFalse(accountsForPlan(plan, tree(shown)), JSON.stringify(shown))
    }
    assert.isTrue(accountsForPlan(line({}, []), tree()))
  })
})
