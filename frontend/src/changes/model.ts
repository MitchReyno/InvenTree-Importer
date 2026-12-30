import {
  defaultLocationDraft,
  type CaptureSnapshotDto,
  type ManualPreviewDto,
  type ManualWorkspaceDto,
  type PreparationNodeDto,
  type PreparationNodeKind,
} from '@invimport/contracts'
import type { ReviewFilter } from '#/operator/review-model'
import { stockDetailLines } from './stock-details'

type Node = PreparationNodeDto
export type TreeItem = { node: Node; children: TreeItem[] }

const SECTIONS: [PreparationNodeKind, string][] = [
  ['purchase_order', 'Purchase order'],
  ['order_line', 'Order lines'],
  ['stock_item', 'Stock items'],
  ['part', 'Parts'],
  ['category', 'Categories'],
  ['parameter_template', 'Parameter templates'],
  ['category_parameter', 'Template links'],
  ['company', 'Companies'],
  ['manufacturer_part', 'Manufacturer parts'],
  ['supplier_part', 'Supplier parts'],
  ['parameter', 'Parameters'],
  ['attachment', 'Images and attachments'],
  ['location', 'Locations'],
]

export const STATE_LABELS: Record<Node['state'], string> = {
  new: 'New',
  update: 'Update',
  exists: 'Exists',
  choose: 'Choose',
  not_ticked: 'Not ticked',
}

type Change = NonNullable<Node['changes']>[number]

/** "5% → 1%" on the field's own row, else "Tolerance: 5% → 1%" or "Adds Image: Tube label". */
function changeText({ field, before, after }: Change, label: string) {
  const values = `${before ?? 'none'} → ${after ?? 'none'}`
  if (field === label) {
    return values
  }
  return before === null && after !== null ? `Adds ${field}: ${after}` : `${field}: ${values}`
}

/** An update's changes, each on its own line. */
const changeLines = (node: Node) =>
  (node.changes ?? []).map((change) => changeText(change, node.label)).join('\n')

/** What a node's row says after its label: what it carries, adds or changes. */
export function nodeLines(node: Node) {
  return [node.detail, ...stockDetailLines(node.stock_details), changeLines(node)].filter(
    (line) => line !== null && line !== '',
  )
}

const ON_A_PART: readonly string[] = ['parameter', 'manufacturer_part', 'supplier_part']

/** What a file can go on, in a row's words. */
const FILE_RECORDS: Partial<Record<Node['kind'], string>> = {
  part: 'Part',
  manufacturer_part: 'manufacturer part',
  stock_item: 'stock item',
}

/**
 * By type, the record a file goes on or the existing Part a new or changed row is on, which the
 * tree shows by its place.
 */
export function onRecord(node: Node, nodes: readonly Node[]) {
  const parent = nodes.find(({ key }) => key === node.parent_key)
  const holder = parent && FILE_RECORDS[parent.kind]
  if (node.kind === 'attachment' && holder) {
    // One known only by its number already says what it is.
    return `on ${holder} ${parent.label.replace(/^Manufacturer part (?=#)/, '')}`
  }
  if (!ON_A_PART.includes(node.kind) || !['new', 'update'].includes(node.state)) {
    return null
  }
  return parent && parent.state !== 'new' ? `on ${parent.label}` : null
}

/**
 * By type: one section per record type; updates to existing records are listed on their own.
 * Lots left out of the preparation are not records it makes, so only the tree keeps them.
 */
export function byType(nodes: Node[]) {
  const sections = SECTIONS.map(([kind, title]) => ({
    title,
    nodes: nodes.filter(
      (node) => node.kind === kind && node.state !== 'update' && node.state !== 'not_ticked',
    ),
  }))
  sections.push({
    title: 'Changes to existing records',
    nodes: nodes.filter((node) => node.state === 'update'),
  })
  return sections.filter((section) => section.nodes.length > 0)
}

export function summary(nodes: Node[]) {
  return {
    new: nodes.filter((node) => node.state === 'new').length,
    update: nodes.filter((node) => node.state === 'update').length,
  }
}

function nest(roots: Node[], childrenOf: (node: Node) => Node[]): TreeItem[] {
  return roots.map((node) => ({ node, children: nest(childrenOf(node), childrenOf) }))
}

/** Records with no place under a category or Part, listed after those that have one. */
const STANDALONE: readonly string[] = ['parameter_template', 'company', 'purchase_order']

/** The category view leaves out locations, and companies InvenTree has, which its rows name. */
const inCategoryTree = ({ kind, state }: Node) =>
  kind !== 'location' && (kind !== 'company' || state !== 'exists')

/**
 * Category › Part › its records and stock, then the new parameter templates and companies, and
 * the order with its lines; a
 * stock item names its location on its row.
 */
export function categoryTree(nodes: Node[]): TreeItem[] {
  const places = new Map(
    nodes.filter((node) => node.kind === 'location').map((node) => [node.key, node.label]),
  )
  const shown = nodes.filter(inCategoryTree).map((node) =>
    node.kind === 'stock_item' && node.state !== 'not_ticked'
      ? {
          ...node,
          label: `${node.label} · ${(node.location_key && places.get(node.location_key)) || 'No location'}`,
        }
      : node,
  )
  const keys = new Set(shown.map((node) => node.key))
  const roots = shown.filter((node) => node.parent_key === null || !keys.has(node.parent_key))
  return nest(
    [
      ...roots.filter(({ kind }) => !STANDALONE.includes(kind)),
      ...roots.filter(({ kind }) => STANDALONE.includes(kind)),
    ],
    (parent) => shown.filter((node) => node.parent_key === parent.key),
  )
}

// TODO(#1449): InvenTree uses the Part's default location for such stock, if it has one.
const NO_LOCATION: Node = {
  key: 'location:none',
  kind: 'location',
  label: 'No location',
  state: 'exists',
  parent_key: null,
  location_key: null,
  lot_id: null,
  part_subject_id: null,
  detail: null,
}

/** Location › stock item › its attachments. */
export function locationTree(nodes: Node[]): TreeItem[] {
  // A lot left out goes to no location, so grouping by location leaves it to the category tree.
  const stock = nodes.filter((node) => node.kind === 'stock_item' && node.state !== 'not_ticked')
  const roots = nodes.filter((node) => node.kind === 'location')
  const known = new Set(roots.map((node) => node.key))
  if (stock.some((node) => node.location_key === null || !known.has(node.location_key))) {
    roots.push(NO_LOCATION)
  }
  const keys = new Set(roots.map((node) => node.key))

  const placed = (node: Node) =>
    node.location_key !== null && keys.has(node.location_key) ? node.location_key : NO_LOCATION.key

  return nest(roots, (parent) =>
    parent.kind === 'location'
      ? stock.filter((node) => placed(node) === parent.key)
      : nodes.filter((node) => node.parent_key === parent.key && node.kind === 'attachment'),
  )
}

export function flatten(items: TreeItem[]): Node[] {
  return items.flatMap((item) => [item.node, ...flatten(item.children)])
}

const APPROVED = 'original_contribution_already_approved'

/** Lots a round added or still has, so no other may add them. */
export function claimedLotIds({ lots }: Pick<ManualWorkspaceDto, 'lots'>): ReadonlySet<string> {
  const claimed = lots.filter(({ issues }) => issues.some(({ code }) => code === APPROVED))
  return new Set(claimed.map((lot) => lot.lot_id))
}

/** Reviewed lots with nothing to fix, not yet added. */
export function readyLotIds(workspace: Pick<ManualWorkspaceDto, 'lots'>) {
  return workspace.lots
    .filter((lot) => lot.reviewed && lot.issues.length === 0)
    .map((lot) => lot.lot_id)
}

/** Lots not ready to add, with the Review filter that shows why; added lots are in Added. */
export type LeftOutLot = { lotId: string; reason: string; filter: ReviewFilter }

/** The Review filter that lists a lot with this issue; others open the lot under All. */
const ISSUE_FILTERS: Record<string, ReviewFilter> = {
  part_choice_required: 'blocking',
  quantity_required: 'blocking',
  field_unanswered: 'blocking',
  value_unconfirmed: 'blocking',
  question_unanswered: 'blocking',
  agent_problem_open: 'blocking',
  location_required: 'blocking',
  location_conflict: 'blocking',
  location_groups_unavailable: 'blocking',
  location_draft_parent_invalid: 'blocking',
  catalogue_draft_refused: 'blocking',
  catalogue_draft_unplanned: 'blocking',
  warning_unresolved: 'warnings',
  changed_after_review: 'changed',
  lot_excluded: 'excluded',
}

/** The Review filter an issue's lot opens under. */
export const issueFilter = (code: string): ReviewFilter => ISSUE_FILTERS[code] ?? 'all'

/** Whether the operator settles the issue in Review, rather than reviewing or including the lot. */
const settled = (code: string) => !['changed', 'excluded'].includes(issueFilter(code))

/** Everything to settle on the lots that can't be approved yet, in the lots' order. */
export function issuesToSettle(workspace: Pick<ManualWorkspaceDto, 'lots'>) {
  return workspace.lots
    .filter(
      ({ issues }) => !issues.some(({ code }) => code === APPROVED || code === 'lot_excluded'),
    )
    .flatMap(({ issues }) => issues.filter(({ code }) => settled(code)))
}

export function leftOutLots(workspace: Pick<ManualWorkspaceDto, 'lots'>): LeftOutLot[] {
  return workspace.lots.flatMap((lot): LeftOutLot[] => {
    if (lot.issues.some((issue) => issue.code === APPROVED)) {
      return []
    }
    if (lot.issues.length > 0) {
      const issue = lot.issues[0]
      return [{ lotId: lot.lot_id, reason: issue.message, filter: issueFilter(issue.code) }]
    }
    return lot.reviewed
      ? []
      : [{ lotId: lot.lot_id, reason: 'Not reviewed', filter: 'needs_review' }]
  })
}

/**
 * What the preview alone shows (stock items, their Parts and locations) while the tree is read,
 * or where it is unavailable; the tree adds the catalogue records.
 */
export function previewNodes(preview: ManualPreviewDto): Node[] {
  const nodes = new Map<string, Node>()

  const add = (
    node: Omit<Node, 'parent_key' | 'location_key' | 'lot_id' | 'part_subject_id' | 'detail'> &
      Partial<Node>,
  ) => {
    if (!nodes.has(node.key)) {
      nodes.set(node.key, {
        parent_key: null,
        location_key: null,
        lot_id: null,
        part_subject_id: null,
        detail: null,
        ...node,
      })
    }
  }

  for (const effect of preview.effects) {
    const part =
      effect.part_id === null ? `part:op:${effect.part_operation_key}` : `part:pk:${effect.part_id}`
    const location =
      effect.location_id !== null
        ? `location:${effect.location_id}`
        : effect.location_operation_key
          ? `location:op:${effect.location_operation_key}`
          : null
    add({
      key: part,
      kind: 'part',
      label: effect.part_label,
      state: effect.part_id === null ? 'new' : 'exists',
    })
    if (location) {
      add({
        key: location,
        kind: 'location',
        label: effect.location_label,
        state: effect.location_id === null ? 'new' : 'exists',
      })
    }
    add({
      key: `stock:${effect.lot_id}`,
      kind: 'stock_item',
      label: `${effect.lot_label} · ${effect.quantity}`,
      state: 'new',
      parent_key: part,
      location_key: location,
      lot_id: effect.lot_id,
      ...(effect.stock_details ? { stock_details: effect.stock_details } : {}),
    })
  }
  return [...nodes.values()]
}

type StockEffect = ManualPreviewDto['effects'][number]

/**
 * The lot's location when it differs from the batch default, else null. A new location appears in
 * a plan only as the batch default's draft, so a stock item placed by an operation key is at it.
 */
export function overridingLocation(batch: CaptureSnapshotDto, effect: StockEffect) {
  const fallback = batch.defaults.location
  const atDefault =
    fallback.mode === 'set'
      ? effect.location_id === fallback.value.pk
      : effect.location_id === null &&
        effect.location_operation_key !== undefined &&
        defaultLocationDraft(batch) !== null

  return atDefault ? null : effect.location_label || 'No location'
}

/** The stock items each node leads to: under it through `parent_key`, or placed at a location. */
function stockUnder(nodes: Node[]) {
  const children = new Map<string, Node[]>()
  for (const node of nodes) {
    if (node.parent_key !== null) {
      children.set(node.parent_key, [...(children.get(node.parent_key) ?? []), node])
    }
  }
  const stock = new Map<string, Node[]>()

  const collect = (node: Node): Node[] => {
    const known = stock.get(node.key)
    if (known) {
      return known
    }
    const below = (children.get(node.key) ?? []).flatMap(collect)
    const placed =
      node.kind === 'location'
        ? nodes.filter((item) => item.kind === 'stock_item' && item.location_key === node.key)
        : []
    const found = node.kind === 'stock_item' ? [node, ...below] : [...below, ...placed]
    stock.set(node.key, found)
    return found
  }

  for (const node of nodes) {
    collect(node)
  }
  return stock
}

/**
 * The preparation's records as the operator's ticks leave them, until the new preparation is
 * read. A lot unticked since it was prepared keeps its stock item and attachments, marked Not
 * ticked; so does a record whose stock is all unticked lots', such as a new Part (with its
 * parameters, sourcing and images under it) or a new location. A company, parameter template or purchase
 * order has no link to the stock it serves in the tree, so it stays as prepared.
 */
export function withTicks(nodes: Node[], prepared: readonly string[], ticked: readonly string[]) {
  const unticked = new Set(prepared.filter((lot) => !ticked.includes(lot)))
  if (unticked.size === 0) {
    return nodes
  }
  const stock = stockUnder(nodes)
  const byKey = new Map(nodes.map((node) => [node.key, node]))
  const left = new Map<string, boolean>()

  const reachesOnlyUnticked = (node: Node) => {
    // A lot the preparation already left out makes nothing, so it does not keep a record.
    const made = (stock.get(node.key) ?? []).filter((item) => item.state !== 'not_ticked')

    return (
      made.length > 0 && made.every((item) => item.lot_id !== null && unticked.has(item.lot_id))
    )
  }

  const isLeft = (node: Node): boolean => {
    const known = left.get(node.key)
    if (known !== undefined) {
      return known
    }
    const parent = node.parent_key === null ? undefined : byKey.get(node.parent_key)
    const value =
      node.lot_id !== null
        ? unticked.has(node.lot_id)
        : reachesOnlyUnticked(node) || (parent !== undefined && isLeft(parent))
    left.set(node.key, value)
    return value
  }

  return nodes.map((node) => {
    if (node.state === 'not_ticked' || !isLeft(node)) {
      return node
    }

    return {
      ...node,
      state: 'not_ticked' as const,
      detail: node.lot_id !== null ? 'Left for later' : 'Only unticked lots use it',
      changes: undefined,
      stock_details: undefined,
    }
  })
}
