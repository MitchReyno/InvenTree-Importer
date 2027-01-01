import { useSystemClock } from '#test/support/clocks.ts'
import { effectsManifestDigestFor } from '#/execution/effects/effects-capability.ts'
import {
  partDestinationKey,
  partTransferEffects,
} from '#/execution/attachments/part-attachment-plan.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { canonical, DecodeError } from '@invimport/contracts/json'
import {
  validate,
  type CaptureObservationDto,
  type InventoryPartSpecDto,
} from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { sha256 } from '#/db/authority.ts'
import {
  decodeEffectsPlan,
  logicalEffectKey,
  partEffects,
  partSpecDigest,
  EFFECTS_BUILD,
  MAX_CATALOGUE_EFFECTS,
  OWNED_EFFECTS_CAPABILITY,
  type EffectsPlan,
} from '#/execution/effects/effects-plan.ts'
import {
  attributedPks,
  replyRules,
  supportedResponseEvidence,
} from '#/execution/effects/effects-evidence.ts'
import { stockSteps } from '#/execution/effects/stock-steps.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { validatePartSpec } from '#/capture/part-spec.ts'
import { planCapacityIssue } from '#/review/prepare-selection.service.ts'

useSystemClock()

/** `plan` with the steps its records derive. */
function indexed(plan: EffectsPlan): EffectsPlan {
  const effects = [
    ...plan.parts.flatMap((part) => partEffects(part)),
    ...partTransferEffects(plan.partAttachments),
    ...stockSteps(plan.operations, plan.attachments),
  ]
  return { ...plan, effects }
}

/** What a reply to a Part create proves. */
function created(reply: Buffer, body: Parameters<typeof supportedResponseEvidence>[2]) {
  return supportedResponseEvidence(201, reply, body, 201, replyRules('create_part'))
}

describe('effects-plan', () => {
  function fixture() {
    const context = randomUUID()
    const source = randomUUID()
    const subject = randomUUID()
    const category = {
      observation_id: randomUUID(),
      target_context_id: context,
      model: 'category' as const,
      pk: '81',
    }
    const spec: InventoryPartSpecDto = {
      name: 'Counted resistor',
      category,
      parameters: [],
      manufacturer: null,
      supplier: null,
      tags: [],
    }
    const part = { subjectId: subject, spec, specDigest: partSpecDigest(spec), prior: null }
    const contribution = randomUUID()
    const plan = indexed({
      version: 'bench-effects-plan/5',
      build: EFFECTS_BUILD,
      capability: OWNED_EFFECTS_CAPABILITY,
      deploymentId: randomUUID(),
      targetId: randomUUID(),
      contextId: context,
      epoch: randomUUID(),
      continuity: 'owned-test',
      sourceId: source,
      originalSourceKey: source,
      mediaConfigured: false,
      manifestDigest: effectsManifestDigestFor(OWNED_EFFECTS_CAPABILITY),
      parts: [part],
      partAttachments: [],
      locations: [],
      companies: [],
      partImages: [],
      gapsFills: [],
      effects: [],
      operations: [
        {
          operationKey: randomUUID(),
          contributionKey: contribution,
          part: null,
          partOperationKey: logicalEffectKey(subject, 'create_part'),
          location: null,
          locationOperationKey: null,
          quantity: '9007199254740.123456',
          barcode: contributionBarcode(source, contribution),
          details: {},
          tags: [],
        },
      ],
      evidence: [],
      attachments: [],
      mediaInputsDigest: 'a'.repeat(64),
      catalogue: [],
      existingPartChanges: [],
      manufacturerDatasheets: [],
      recordFiles: { basisDigest: 'b'.repeat(64) },
    })
    return { plan, spec, context, category }
  }

  function decode(plan: unknown) {
    const bytes = Buffer.from(canonical(plan))
    return decodeEffectsPlan(bytes, sha256(bytes))
  }

  test('versioned effects plan retains one logical Part output and exact stock strings', () => {
    const { plan } = fixture()
    assert.deepEqual(decode(plan), plan)
    const invalid = [
      { ...plan, extra: true },
      { ...plan, effects: [] },
      { ...plan, operations: [{ ...plan.operations[0], partOperationKey: randomUUID() }] },
      { ...plan, operations: [{ ...plan.operations[0], part: '93' }] },
      { ...plan, operations: [plan.operations[0], plan.operations[0]] },
      {
        ...plan,
        parts: [{ ...plan.parts[0], spec: { ...plan.parts[0].spec, tags: ['SMD', 'smd'] } }],
      },
    ]
    for (const changed of invalid) {
      assert.throws(() => decode(changed), DecodeError)
    }
  })

  test('a plan of an earlier version is refused', () => {
    const { plan } = fixture()
    for (const version of [
      'bench-stock-plan/1',
      'bench-media-plan/1',
      'bench-effects-plan/1',
      'bench-effects-plan/2',
      'bench-effects-plan/3',
      'bench-effects-plan/4',
    ]) {
      assert.throws(() => decode({ ...plan, version }), /unsupported_effects_plan/)
    }
  })

  test('a plan keeps an exact quantity, and refuses one that is rounded or signed', () => {
    const { plan } = fixture()
    const holding = (quantity: unknown) => ({
      ...plan,
      operations: [{ ...plan.operations[0], quantity }],
    })
    for (const quantity of ['0.000001', '9999999999999.999999', '1', '3.125']) {
      assert.strictEqual(decode(holding(quantity)).operations[0]!.quantity, quantity)
    }
    for (const quantity of ['0', '-1', '1.0', '1e3', '1.0000001', '10000000000000', ' 2']) {
      assert.throws(() => decode(holding(quantity)), /invalid_stock_quantity/)
    }
  })

  test('a plan’s files are bounded, each once, and a crop has its own original beside it', () => {
    const { plan } = fixture()
    const original = (n: number, byteSize = '1') => {
      const versionId = testId('c', n)
      const digest = sha256(String(n)).toString('hex')
      return {
        versionId,
        evidenceId: testId('d', n),
        blobDigest: digest,
        byteSize,
        mediaType: 'image/png' as const,
        kind: 'original' as 'original' | 'derived',
        originalVersionId: versionId,
        originalDigest: digest,
        recipeDigest: null as string | null,
      }
    }
    const first = original(1)
    const crop = {
      ...first,
      versionId: testId('c', 2),
      kind: 'derived' as const,
      recipeDigest: 'c'.repeat(64),
    }
    const holding = (...evidence: (typeof first)[]) =>
      decode({ ...plan, mediaConfigured: true, evidence })
    const many = (count: number, byteSize?: string) =>
      Array.from({ length: count }, (_, index) => original(index + 1, byteSize))

    assert.lengthOf(holding(first, crop).evidence, 2)
    for (const other of [
      [],
      [{ ...first, evidenceId: testId('d', 9) }],
      [{ ...first, blobDigest: 'e'.repeat(64), originalDigest: 'e'.repeat(64) }],
    ]) {
      assert.throws(() => holding(...other, crop), /media_original_authority_missing/)
    }
    assert.throws(() => holding(first, first), /invalid_media_scope/)
    assert.throws(() => holding(...many(65)), /invalid_effects_media/)
    // Thirteen files of 20 MiB are 260 MiB, past the 256 MiB total.
    assert.throws(() => holding(...many(13, '20971520')), /invalid_media_scope/)
    assert.lengthOf(holding(...many(12, '20971520')).evidence, 12)
  })

  test('public stock preview rejects impossible null/producer unions', () => {
    const effect = {
      lot_id: randomUUID(),
      lot_label: 'A',
      part_label: 'New Part',
      quantity: '1',
      location_id: null,
      location_label: 'No location',
      contribution_key: randomUUID(),
      barcode: 'literal',
    }
    assert.throws(() => validate('ManualEffect', { ...effect, part_id: null }))
    assert.throws(() =>
      validate('ManualEffect', { ...effect, part_id: '93', part_operation_key: randomUUID() }),
    )
    validate('ManualEffect', { ...effect, part_id: null, part_operation_key: randomUUID() })
    validate('ManualEffect', { ...effect, part_id: '93' })
  })

  test('malformed sibling identities cannot discard attributable exact PKs', () => {
    assert.deepEqual(
      attributedPks([
        { pk: '9007199254740993' },
        { pk: 0 },
        { pk: '17' },
        { pk: '9007199254740993' },
        { pk: 'not-an-id' },
        { pk: 9007199254740992 },
      ]),
      ['9007199254740993', '17'],
    )
  })

  test('mapped observations require exact context, category and company semantic role', () => {
    const { spec, context, category } = fixture()
    const observed = {
      id: category.observation_id,
      model: 'category' as const,
      pk: category.pk,
      target_context_id: context,
      label: 'Resistors',
      observed_at: 'fixture',
      mapping: { kind: 'category' as const },
    }
    validatePartSpec(spec, context, [observed])
    assert.throws(() => validatePartSpec(spec, randomUUID(), [observed]))
    assert.throws(() =>
      validatePartSpec(
        {
          ...spec,
          manufacturer: {
            company: {
              observation_id: observed.id,
              target_context_id: context,
              model: 'company',
              pk: '81',
            },
            mpn: 'R1',
          },
        },
        context,
        [observed],
      ),
    )
  })

  test('exact response bytes retain more than32 attributable IDs and unsafe siblings never confirm', () => {
    const pks = Array.from({ length: 100 }, (_, index) => String(index + 1))
    const bytes = Buffer.from(
      `[${pks.map((pk) => `{"pk":"${pk}"}`).join(',')},{"pk":9007199254740993},{"pk":0}]`,
    )
    assert.deepEqual(created(bytes, { name: 'Resistor' }), {
      pks,
      confirmed: false,
    })
    assert.deepEqual(
      created(
        Buffer.from('{"pk":"9007199254740993","name":"Resistor","unsafe":9007199254740993}'),
        { name: 'Resistor' },
      ),
      { pks: ['9007199254740993'], confirmed: false },
    )
    assert.deepEqual(
      created(Buffer.from('{"pk":"9007199254740993","name":"Resistor"}'), {
        name: 'Resistor',
      }),
      { pks: ['9007199254740993'], confirmed: true },
    )
    assert.throws(() => created(Buffer.from('{"pk":"17","p\\u006b":"18"}'), {}))
  })

  test('every parameter citing a category mapping must use that mapping template', () => {
    const { spec, context, category } = fixture()
    const observation = (
      model: 'category' | 'parameter_template' | 'category_parameter',
      pk: string,
      mapping: CaptureObservationDto['mapping'],
    ) => ({
      id: randomUUID(),
      model,
      pk,
      target_context_id: context,
      label: `${model} ${pk}`,
      observed_at: 'fixture',
      mapping,
    })
    const categoryObserved = {
      ...observation('category', category.pk, { kind: 'category' }),
      id: category.observation_id,
    }
    const enabled = {
      kind: 'parameter_template' as const,
      model_type: 'part.part' as const,
      enabled: true,
    }
    const first = observation('parameter_template', '11', enabled)
    const second = observation('parameter_template', '12', enabled)
    const mapping = observation('category_parameter', '31', {
      kind: 'category_parameter',
      category_id: category.pk,
      template_id: first.pk,
    })
    const reference = <M extends 'parameter_template' | 'category_parameter'>(
      observed: { id: string; pk: string },
      model: M,
    ) => ({
      observation_id: observed.id,
      target_context_id: context,
      model,
      pk: observed.pk,
    })
    const parameter = (template: typeof first, value: string) => ({
      template: reference(template, 'parameter_template'),
      category_mapping: reference(mapping, 'category_parameter'),
      value,
    })
    const observations = [categoryObserved, first, second, mapping]
    validatePartSpec({ ...spec, parameters: [parameter(first, '10k')] }, context, observations)
    expect(() =>
      validatePartSpec(
        { ...spec, parameters: [parameter(first, '10k'), parameter(second, '1%')] },
        context,
        observations,
      ),
    ).toThrow(expect.objectContaining({ code: 'parameter_category_incompatible' }))
  })

  test('selected Part attachment freezes exact media and destination without pulling another subject or primary image', () => {
    const { plan } = fixture()
    const part = plan.parts[0]
    const versionId = randomUUID()
    const version = {
      versionId,
      evidenceId: randomUUID(),
      blobDigest: 'b'.repeat(64),
      byteSize: '73',
      mediaType: 'image/png' as const,
      kind: 'original' as const,
      originalVersionId: versionId,
      originalDigest: 'b'.repeat(64),
      recipeDigest: null,
    }
    const transfer = {
      artifactKey: randomUUID(),
      partSubjectId: part.subjectId,
      destinationKey: partDestinationKey(part.subjectId, null, part),
      part: null,
      partOperationKey: logicalEffectKey(part.subjectId, 'create_part'),
      version,
      comment: null,
      prior: null,
    }
    const selected = indexed({
      ...plan,
      mediaConfigured: true,
      evidence: [version],
      partAttachments: [transfer],
    })
    assert.deepEqual(decode(selected), selected)
    assert.throws(() =>
      decode({ ...selected, partAttachments: [{ ...transfer, partSubjectId: randomUUID() }] }),
    )
    assert.throws(() =>
      decode({
        ...selected,
        partAttachments: [{ ...transfer, part: '93', partOperationKey: null }],
      }),
    )
    assert.throws(() =>
      decode({ ...selected, partAttachments: [{ ...transfer, destinationKey: 'primary_image' }] }),
    )
    assert.throws(() => decode({ ...selected, evidence: [] }))
    assert.throws(() => decode({ ...selected, mediaConfigured: false }))
  })

  test('blank, control, overlong and excessive tag names refuse, and one name in two cases; distinct Unicode names remain distinct', () => {
    const { plan, spec, context, category } = fixture()
    const observations = [
      {
        id: category.observation_id,
        model: 'category' as const,
        pk: '81',
        target_context_id: context,
        observed_at: '2020-01-01T00:00:00.000Z',
        label: 'Resistors',
        mapping: { kind: 'category' as const },
      },
    ]
    const planned = (tags: string[]) => {
      const next = { ...spec, tags }
      const part = { ...plan.parts[0], spec: next, specDigest: partSpecDigest(next) }
      return indexed({ ...plan, parts: [part] })
    }
    for (const tags of [[], ['SMD']] as const) {
      validatePartSpec({ ...spec, tags: [...tags] }, context, observations)
      assert.deepEqual(decode(planned([...tags])), planned([...tags]))
    }
    for (const tags of [
      [''],
      [' '],
      ['\n'],
      ['a'.repeat(101)],
      Array.from({ length: 33 }, (_, index) => `tag-${index}`),
    ]) {
      assert.throws(() => validate('InventoryPartSpec', { ...spec, tags }))
    }
    const { tags: _absent, ...withoutTags } = spec
    assert.throws(() => validate('InventoryPartSpec', withoutTags))
    // InvenTree takes `Ω` and `ω` as one tag, as it does `SMD` and `smd`.
    for (const tags of [['\u0001'], ['safe\u0001'], ['\u007f'], ['Ω', 'ω']]) {
      validate('InventoryPartSpec', { ...spec, tags })
      assert.throws(() => decode(planned(tags)), /unsupported_part_spec/)
      assert.throws(() => validatePartSpec({ ...spec, tags }, context, observations))
    }
    const distinct = planned(['Ω', 'O', 'ß', 'SS'])
    assert.deepEqual(decode(distinct), distinct)
  })

  test('native new tag names are part of the create spec; case-duplicate ASCII names refuse', () => {
    const { plan, spec, context, category } = fixture()
    const named = { ...spec, tags: ['SMD', 'Bench intake new tag'] }
    validate('InventoryPartSpec', named)
    validatePartSpec(named, context, [
      {
        id: category.observation_id,
        model: 'category',
        pk: '81',
        target_context_id: context,
        observed_at: '2020-01-01T00:00:00.000Z',
        label: 'Resistors',
        mapping: { kind: 'category' },
      },
    ])
    const duplicate = { ...spec, tags: ['SMD', 'smd'] }
    const part = { ...plan.parts[0], spec: duplicate, specDigest: partSpecDigest(duplicate) }
    assert.throws(() => decode(indexed({ ...plan, parts: [part] })))
  })

  test('create confirmation keeps extra observed tags and every trustworthy identity', () => {
    const body = {
      name: 'Shared resistor Ω',
      category: '81',
      tags: ['SMD', 'Bench intake new tag'],
      copy_category_parameters: false,
    }
    const confirmed = Buffer.from(
      JSON.stringify({
        pk: 8101,
        name: body.name,
        category: body.category,
        tags: [...body.tags, 'added-later'],
        copy_category_parameters: false,
      }),
    )
    assert.deepEqual(created(confirmed, body), {
      pks: ['8101'],
      confirmed: true,
    })
    const missing = Buffer.from(
      JSON.stringify({
        pk: 8101,
        name: body.name,
        category: body.category,
        copy_category_parameters: false,
      }),
    )
    assert.deepEqual(created(missing, body), {
      pks: ['8101'],
      confirmed: false,
    })
    assert.deepEqual(attributedPks([{ pk: '8101' }, { pk: 'invalid' }, { pk: '7777' }]), [
      '8101',
      '7777',
    ])
  })

  test('an oversized supported-effects selection is a typed capacity issue, not a decoder failure', () => {
    const { plan } = fixture()
    assert.strictEqual(planCapacityIssue(plan), null)
    const effects = Array.from({ length: MAX_CATALOGUE_EFFECTS + 1 }, () => plan.effects[0])
    assert.strictEqual(planCapacityIssue({ ...plan, effects })?.code, 'effects_capacity')
    const operations = Array.from({ length: 11 }, () => plan.operations[0])
    assert.strictEqual(planCapacityIssue({ ...plan, operations })?.code, 'effects_capacity')
    const parts = Array.from({ length: 11 }, () => plan.parts[0])
    assert.strictEqual(planCapacityIssue({ ...plan, parts })?.code, 'effects_capacity')
    const oversized = { ...plan.parts[0].spec, name: 'x'.repeat(270000) }
    assert.strictEqual(
      planCapacityIssue({ ...plan, parts: [{ ...plan.parts[0], spec: oversized }] })?.code,
      'effects_capacity',
    )
  })

  test('a frozen spec without a description keeps its digests; a description joins the Part create', () => {
    const frozen: InventoryPartSpecDto = {
      name: 'Frozen resistor',
      category: {
        observation_id: '0b6f9a52-4e1d-4c1a-9f65-000000000901',
        target_context_id: '0b6f9a52-4e1d-4c1a-9f65-000000000001',
        model: 'category',
        pk: '81',
      },
      parameters: [],
      manufacturer: null,
      supplier: null,
      tags: ['SMD'],
    }
    const subjectId = '0b6f9a52-4e1d-4c1a-9f65-000000000010'
    const binding = (spec: InventoryPartSpecDto) => ({
      subjectId,
      spec,
      specDigest: partSpecDigest(spec),
      prior: null,
    })
    // Digests recorded before descriptions existed; an unset description must not move them.
    assert.strictEqual(
      partSpecDigest(frozen),
      '663c48e050f09561b92cefda7e4f0305e496c5aac5164f3b3e7b78b657b265df',
    )
    assert.strictEqual(
      sha256(canonical(partEffects(binding(frozen)))).toString('hex'),
      '6741c7cc5da9de14f74ca5689dd84f56ac9ddc771b6a4cf3fc1de6a5cc3ebb2f',
    )

    const described = { ...frozen, description: 'Through-hole, 1/4 W' }
    const create = partEffects(binding(described)).find((effect) => effect.kind === 'create_part')!
    assert.strictEqual(create.input.description, 'Through-hole, 1/4 W')
    assert.notStrictEqual(partSpecDigest(described), partSpecDigest(frozen))
    const { plan } = fixture()
    const withDescription = indexed({
      ...plan,
      parts: [binding(described)],
      operations: [
        { ...plan.operations[0], partOperationKey: logicalEffectKey(subjectId, 'create_part') },
      ],
    })
    assert.deepEqual(decode(withDescription), withDescription)
  })
})
