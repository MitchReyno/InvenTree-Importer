import { shownSku, type ManualPreviewDto, type PreparationNodeDto } from '@invimport/contracts'
import {
  isEffectsPlan,
  locationCreateKey,
  logicalEffectKey,
} from '#/execution/effects/effects-plan.ts'
import { canonical } from '@invimport/contracts/json'
import { plannedStockDetails } from '#/review/stock-details.ts'
import { gapsFillKey, partImageKey } from '#/execution/effects/stage-effects-scope.ts'
import type { ExecutablePlan, MediaPlanEvidence } from '#/execution/media-plan.ts'
import {
  isPlaceholderEffect,
  orderLineNodeKey,
  orderNodeKey,
  orderNodes,
  placeholderNodeKey,
} from './order-tree.ts'
import { catalogueTree, newRecordKey, type CatalogueNames } from './catalogue-tree.ts'
import {
  changeNodeKey,
  datasheetNodeKey,
  existingPartNodes,
  manufacturerDatasheetNodes,
  wholeLeftOut,
  type ChangeNames,
} from './existing-part-tree.ts'

type FileIds = Pick<MediaPlanEvidence, 'evidenceId' | 'versionId'>

/** A file by its name and, for cut pages, which pages of it. */
const fileNamer =
  (names: TreeNames) =>
  ({ evidenceId, versionId }: FileIds, fallback: string) =>
    [names.evidence?.(evidenceId) || fallback, names.pages?.(versionId)].filter(Boolean).join(' · ')

type Node = PreparationNodeDto
type Label = (observationId: string) => string | undefined

/** Names the plan keeps only as keys: retained files by their ids, parameter templates by pk. */
export interface TreeNames {
  evidence?: (evidenceId: string) => string | undefined
  /** The source pages a version was cut from, for one that is cut pages. */
  pages?: (versionId: string) => string | undefined
  template?: (pk: string) => string | undefined
  record?: CatalogueNames['record']
  draft?: CatalogueNames['draft']
}

/** A lot of the batch the preparation leaves out, with why. */
export type UntickedLot = {
  lot_id: string
  label: string
  reason: string
  part_subject_id: string | null
}

const clip = (text: string) => Array.from(text).slice(0, 512).join('')

const joined = (parts: (string | false | null | undefined)[]) => {
  const text = parts.filter((part): part is string => Boolean(part)).join(' · ')
  return text ? clip(text) : null
}

const KNOWN = new Set([
  'bench-stock-plan/1',
  'bench-media-plan/1',
  'bench-effects-plan/1',
  'bench-effects-plan/2',
  'bench-effects-plan/3',
  'bench-effects-plan/4',
  'bench-effects-plan/5',
])

/**
 * Every record a stored plan creates or uses, read without changing the plan or its preview.
 * Catalogue names come from the batch's retained observations; the plan keeps only their keys.
 */
export function preparationTree(
  plan: ExecutablePlan,
  preview: ManualPreviewDto,
  label: Label,
  unticked: readonly UntickedLot[] = [],
  names: TreeNames = {},
): Node[] | null {
  if (!KNOWN.has(plan.version)) {
    return null
  }
  const nodes: Node[] = []
  const seen = new Set<string>()

  const add = (
    node: Omit<Node, 'parent_key' | 'location_key' | 'lot_id' | 'part_subject_id' | 'detail'> &
      Partial<Node>,
  ) => {
    if (seen.has(node.key)) {
      return
    }
    seen.add(node.key)
    nodes.push({
      parent_key: null,
      location_key: null,
      lot_id: null,
      part_subject_id: null,
      detail: null,
      ...node,
      label: clip(node.label),
    })
  }

  const bindings = isEffectsPlan(plan) ? plan.parts : []

  const effectOf = (lotId: string) => preview.effects.find((effect) => effect.lot_id === lotId)

  const tree = catalogueTree(plan, {
    observation: label,
    record: names.record,
    draft: names.draft,
  })
  for (const { detail, ...node } of tree.nodes()) {
    add({ ...node, detail: detail && clip(detail) })
  }
  // A record made by an earlier run is used by its pk, so it is keyed by that pk.
  for (const company of (isEffectsPlan(plan) && plan.companies) || []) {
    add({
      key: company.prior ? `company:${company.prior.pk}` : `company:new:${company.draftId}`,
      kind: 'company',
      label: company.spec.name,
      state: company.prior ? 'exists' : 'new',
      detail: company.prior
        ? null
        : joined([
            company.spec.description,
            company.spec.isManufacturer && 'Also a manufacturer',
            company.spec.logo && 'Logo sent with the create',
          ]),
    })
  }
  for (const binding of bindings) {
    add({ ...tree.named('category', binding.spec.category), kind: 'category', state: 'exists' })
  }
  // The plan's own drafts are shown above, so a drafted company left here was made already.
  for (const binding of bindings) {
    for (const company of [binding.spec.manufacturer?.company, binding.spec.supplier?.company]) {
      if (company) {
        add({ ...tree.named('manufacturer', company), kind: 'company', state: 'exists' })
      }
    }
  }
  const newLocations = (isEffectsPlan(plan) && plan.locations) || []

  const locationKey = (operation: ExecutablePlan['operations'][number]) => {
    if (operation.location !== null) {
      return `location:${operation.location}`
    }
    const pending = 'locationOperationKey' in operation ? operation.locationOperationKey : null
    const draft = pending
      ? newLocations.find((binding) => locationCreateKey(binding.draftId) === pending)
      : undefined
    return draft ? locationNodeKey(draft) : null
  }

  const locationNodeKey = (binding: (typeof newLocations)[number]) =>
    binding.prior ? `location:${binding.prior.pk}` : `location:new:${binding.draftId}`

  for (const operation of plan.operations) {
    if (operation.location !== null) {
      add({
        key: `location:${operation.location}`,
        kind: 'location',
        label: effectOf(operation.operationKey)?.location_label ?? `Location ${operation.location}`,
        state: 'exists',
      })
    }
  }
  for (const binding of newLocations) {
    add({
      key: locationNodeKey(binding),
      kind: 'location',
      label: binding.spec.name,
      state: binding.prior ? 'exists' : 'new',
      detail: binding.prior
        ? null
        : joined([
            binding.spec.description,
            binding.spec.parent && `Inside location ${binding.spec.parent}`,
          ]),
    })
  }

  // A Part made by an earlier run is used by pk; it still belongs to its batch Part.
  const subjectOf = (operation: ExecutablePlan['operations'][number]) => {
    if (operation.part !== null) {
      return bindings.find((binding) => binding.prior?.pk === operation.part)?.subjectId ?? null
    }
    const key = 'partOperationKey' in operation ? operation.partOperationKey : null
    return (
      bindings.find((binding) => logicalEffectKey(binding.subjectId, 'create_part') === key)
        ?.subjectId ?? null
    )
  }

  const partKey = (operation: ExecutablePlan['operations'][number]) => {
    const subject = subjectOf(operation)
    return subject ? `part:${subject}` : `part:pk:${operation.part}`
  }

  for (const binding of bindings) {
    add({
      key: `part:${binding.subjectId}`,
      kind: 'part',
      label: binding.spec.name,
      state: binding.prior ? 'exists' : 'new',
      parent_key: tree.named('category', binding.spec.category).key,
      part_subject_id: binding.subjectId,
      detail: binding.prior
        ? null
        : joined([
            binding.spec.description,
            binding.spec.tags.length > 0 && `Tags: ${binding.spec.tags.join(', ')}`,
          ]),
    })
  }
  for (const operation of plan.operations) {
    if (operation.part !== null && !subjectOf(operation)) {
      add({
        key: `part:pk:${operation.part}`,
        kind: 'part',
        label: effectOf(operation.operationKey)?.part_label ?? `Part ${operation.part}`,
        state: 'exists',
      })
    }
  }
  for (const binding of bindings) {
    const parent = `part:${binding.subjectId}`
    const state = binding.prior ? 'exists' : 'new'
    const owned = { parent_key: parent, part_subject_id: binding.subjectId, state } as const
    for (const parameter of binding.spec.parameters) {
      const template = parameter.template
      add({
        key: `parameter:${binding.subjectId}:${tree.templateId(template)}`,
        kind: 'parameter',
        label: `${tree.named('parameter_template', template).label}: ${parameter.value}`,
        ...owned,
      })
    }
    const { manufacturer, supplier } = binding.spec
    if (manufacturer) {
      add({
        key: `manufacturer_part:${binding.subjectId}`,
        kind: 'manufacturer_part',
        label: `${manufacturer.mpn} · ${tree.named('manufacturer', manufacturer.company).label}`,
        ...owned,
      })
    }
    if (supplier) {
      add({
        key: `supplier_part:${binding.subjectId}`,
        kind: 'supplier_part',
        label: `${shownSku(supplier.sku)} · ${tree.named('manufacturer', supplier.company).label}`,
        ...owned,
      })
    }
  }

  for (const operation of plan.operations) {
    const effect = effectOf(operation.operationKey)
    add({
      key: `stock:${operation.operationKey}`,
      kind: 'stock_item',
      label: `${effect?.lot_label ?? 'Lot'} · ${operation.quantity}`,
      state: 'new',
      parent_key: partKey(operation),
      location_key: locationKey(operation),
      lot_id: operation.operationKey,
      part_subject_id: subjectOf(operation),
      ...(effect?.stock_details ? { stock_details: effect.stock_details } : {}),
    })
  }
  for (const node of orderNodes(plan, preview)) {
    add(node)
  }
  for (const attachment of 'attachments' in plan ? plan.attachments : []) {
    const shown = preview.attachments?.find((item) => item.artifact_key === attachment.artifactKey)
    const operation = plan.operations.find(
      (value) => value.operationKey === attachment.stockOperationKey,
    )
    add({
      key: `attachment:${attachment.artifactKey}`,
      kind: 'attachment',
      label: shown?.evidence_label ?? 'Attachment',
      state: 'new',
      parent_key: `stock:${attachment.stockOperationKey}`,
      lot_id: attachment.stockOperationKey,
      part_subject_id: operation ? subjectOf(operation) : null,
    })
  }
  const versions = isEffectsPlan(plan) ? plan.evidence : []
  const fileName = fileNamer(names)
  for (const attachment of preview.part_attachments ?? []) {
    const transfer = isEffectsPlan(plan)
      ? plan.partAttachments.find((item) => item.artifactKey === attachment.artifact_key)
      : undefined
    const role = transfer?.comment
    const kind = role || (attachment.media_type === 'application/pdf' ? 'PDF' : 'Image')
    const file = fileName(
      { evidenceId: attachment.evidence_id, versionId: attachment.version_id },
      'Selected file',
    )
    const parent =
      attachment.part_id === null
        ? `part:${attachment.part_subject_id}`
        : bindings.some((binding) => binding.subjectId === attachment.part_subject_id)
          ? `part:${attachment.part_subject_id}`
          : `part:pk:${attachment.part_id}`
    add({
      key: `attachment:${attachment.artifact_key}`,
      kind: 'attachment',
      label: `${kind} · ${file}`,
      state: attachment.prior_remote_pk ? 'exists' : 'new',
      detail: transfer && role ? wholeLeftOut(transfer.version, versions) : null,
      parent_key: parent,
      part_subject_id: attachment.part_subject_id,
    })
    // A plan never rewrites an existing Part's own fields; a new file is what it changes there.
    if (!attachment.prior_remote_pk) {
      partGains(nodes, parent, kind, file)
    }
  }
  addStageEffects(plan, nodes, add, partKey, names)
  addExistingPartChanges(plan, add, partKey, {
    template: (pk) => names.template?.(pk) || `Parameter ${pk}`,
    company: (company) => tree.namedBy('manufacturer', company).label,
  })
  const datasheets = (isEffectsPlan(plan) && plan.manufacturerDatasheets) || []
  for (const { parent_key: parent, gains, ...node } of manufacturerDatasheetNodes(datasheets, {
    fileName: (version) => fileName(version, 'Datasheet PDF'),
    versions,
    partKey: (part) => targetKey(plan, partKey, part, null),
  })) {
    add({ ...node, parent_key: parent })
    if (gains) {
      partGains(nodes, parent, gains.field, gains.after)
    }
  }
  for (const lot of unticked) {
    const part = lot.part_subject_id ? `part:${lot.part_subject_id}` : null
    add({
      key: `unticked:${lot.lot_id}`,
      kind: 'stock_item',
      label: lot.label,
      state: 'not_ticked',
      detail: clip(lot.reason),
      parent_key: part && seen.has(part) ? part : null,
      lot_id: lot.lot_id,
      part_subject_id: lot.part_subject_id,
    })
  }
  return nodes
}

type AddNode = (
  node: Omit<Node, 'parent_key' | 'location_key' | 'lot_id' | 'part_subject_id' | 'detail'> &
    Partial<Node>,
) => void
type Operation = ExecutablePlan['operations'][number]

/** The node key each kind of plan effect is shown under; a kind with none cannot be shown. */
function effectNodeKey(effect: {
  kind: string
  operationKey: string
  partSubjectId: string
  input: Record<string, string>
}) {
  switch (effect.kind) {
    case 'create_part':
      return `part:${effect.partSubjectId}`
    case 'parameter':
      return `parameter:${effect.partSubjectId}:${effect.input.template ?? effect.input.template_operation_key}`
    case 'manufacturer':
      return `manufacturer_part:${effect.partSubjectId}`
    case 'supplier':
      return isPlaceholderEffect(effect)
        ? placeholderNodeKey(effect.partSubjectId)
        : `supplier_part:${effect.partSubjectId}`
    case 'part_attachment':
      return `attachment:${effect.input.artifact_key}`
    case 'create_location':
      return `location:new:${effect.partSubjectId}`
    case 'create_company':
      return `company:new:${effect.partSubjectId}`
    case 'create_category':
      return newRecordKey('category', effect.partSubjectId)
    case 'create_template':
      return newRecordKey('parameter_template', effect.partSubjectId)
    case 'create_category_link':
      return newRecordKey('category_parameter', effect.partSubjectId)
    case 'create_manufacturer':
      return newRecordKey('manufacturer', effect.partSubjectId)
    case 'part_image':
      return `part_image:${effect.operationKey}`
    case 'datasheet_fill':
      return `datasheet:${effect.operationKey}`
    case 'parameter_fill':
      return `parameter_fill:${effect.operationKey}`
    case 'parameter_change':
    case 'add_manufacturer_part':
    case 'add_supplier_part':
      return changeNodeKey(effect.operationKey)
    case 'manufacturer_datasheet':
      return datasheetNodeKey(effect.operationKey)
    // A link is the stock line's own attribution, and its tags and notes are among its details; its
    // upload is the stock attachment shown.
    case 'link_stock_barcode':
    case 'stock_tags':
    case 'stock_note':
      return `stock:${effect.partSubjectId}`
    case 'stock_attachment':
      return `attachment:${effect.input.artifact}`
    // Its note, issue and completion are among what the order's own row says.
    case 'create_order':
    case 'order_note':
    case 'issue_order':
    case 'complete_order':
      return orderNodeKey(effect.partSubjectId)
    case 'create_order_line':
      return orderLineNodeKey(effect.partSubjectId)
    default:
      return null
  }
}

/** Whether the stock item is shown with exactly the details and tags a `/5` line adds it with. */
function showsDetails(operation: Operation, node: Node) {
  if (!('details' in operation)) {
    return true
  }
  const { details, tags } = operation
  return canonical(plannedStockDetails(node.stock_details)) === canonical({ details, tags })
}

/**
 * Whether the nodes show every write the stored plan makes: each effect, stock line and stock
 * attachment. Approval waits for this, so a plan the UI cannot fully show is never approved.
 */
export function accountsForPlan(plan: ExecutablePlan, nodes: readonly Node[] | null) {
  if (nodes === null) {
    return false
  }
  const shown = new Set(nodes.map((node) => node.key))
  const effects = isEffectsPlan(plan) ? plan.effects : []
  const effectsShown = effects.every((effect) => {
    const key = effectNodeKey(effect)
    return key !== null && shown.has(key)
  })
  const stockShown = plan.operations.every((operation) => {
    const node = nodes.find((item) => item.key === `stock:${operation.operationKey}`)
    return node !== undefined && showsDetails(operation, node)
  })
  const attachments = 'attachments' in plan ? plan.attachments : []
  const attachmentsShown = attachments.every((attachment) =>
    shown.has(`attachment:${attachment.artifactKey}`),
  )
  return effectsShown && stockShown && attachmentsShown
}

/** Marks an existing record as updated, naming the field an effect gives it. */
// TODO(#1432): the write has its own row as new, so it is counted twice.
function partGains(nodes: Node[], partKey: string, field: string, after: string) {
  const part = nodes.find((node) => node.key === partKey)
  if (!part || part.state === 'new') {
    return
  }
  part.state = 'update'
  part.changes = [...(part.changes ?? []), { field: clip(field), before: null, after: clip(after) }]
}

/** The Part node a write goes under: the one its stock line is on. */
function targetKey(
  plan: ExecutablePlan,
  partKey: (operation: Operation) => string,
  part: string | null,
  partOperationKey: string | null,
) {
  const operation = plan.operations.find((value) =>
    part === null
      ? 'partOperationKey' in value && value.partOperationKey === partOperationKey
      : value.part === part,
  )
  return operation ? partKey(operation) : `part:pk:${part}`
}

/** `/5`'s changes to an existing Part, each under the Part. */
function addExistingPartChanges(
  plan: ExecutablePlan,
  add: AddNode,
  partKey: (operation: Operation) => string,
  names: ChangeNames,
) {
  const changes = (isEffectsPlan(plan) && plan.existingPartChanges) || []
  for (const { part, node } of existingPartNodes(changes, names)) {
    const parent = targetKey(plan, partKey, part, null)
    const shown = node.changes?.map(({ field, before, after }) => ({
      field: clip(field),
      before: before && clip(before),
      after: after && clip(after),
    }))
    add({ ...node, parent_key: parent, ...(shown ? { changes: shown } : {}) })
  }
}

/**
 * `/3`'s Part images and gaps fills, each under the Part it writes to with its artifact or value.
 * An existing Part gaining a field is an update; filling an existing empty row updates that row.
 */
function addStageEffects(
  plan: ExecutablePlan,
  nodes: Node[],
  add: AddNode,
  partKey: (operation: Operation) => string,
  names: TreeNames,
) {
  if (!isEffectsPlan(plan)) {
    return
  }

  const targetOf = (part: string | null, partOperationKey: string | null) =>
    targetKey(plan, partKey, part, partOperationKey)

  const fileName = fileNamer(names)

  for (const image of plan.partImages ?? []) {
    const parent = targetOf(image.part, image.partOperationKey)
    const artifact = fileName(image.version, 'Confirmed image')
    add({
      key: `part_image:${partImageKey(image)}`,
      kind: 'attachment',
      label: `Part image · ${artifact}`,
      state: 'new',
      parent_key: parent,
      part_subject_id: image.partSubjectId,
    })
    partGains(nodes, parent, 'Image', artifact)
  }
  for (const fill of plan.gapsFills ?? []) {
    const parent = targetOf(fill.part, null)
    const key = gapsFillKey(fill)
    if (fill.kind === 'datasheet') {
      const artifact = fileName(fill.version, 'Datasheet PDF')
      add({
        key: `datasheet:${key}`,
        kind: 'attachment',
        label: `Datasheet · ${artifact}`,
        state: 'new',
        parent_key: parent,
        part_subject_id: fill.partSubjectId,
      })
      partGains(nodes, parent, 'Datasheet', artifact)
      continue
    }
    const template = names.template?.(fill.template) || `Parameter ${fill.template}`
    const update = fill.expected.row !== null
    add({
      key: `parameter_fill:${key}`,
      kind: 'parameter',
      // An update's row names the field, and its change gives the value.
      label: update ? template : `${template}: ${fill.value}`,
      state: update ? 'update' : 'new',
      parent_key: parent,
      part_subject_id: fill.partSubjectId,
      ...(update
        ? { changes: [{ field: clip(template), before: null, after: clip(fill.value) }] }
        : {}),
    })
    if (!update) {
      partGains(nodes, parent, template, fill.value)
    }
  }
}
