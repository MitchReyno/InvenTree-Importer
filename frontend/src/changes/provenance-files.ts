import type { CaptureSnapshotDto, ManualPreviewDto, ManualRunDto } from '@invimport/contracts'
import { PROMISES } from '#/changes/promises'
import { waitingFor } from '#/changes/runner-waits'

export type RecordFiles = NonNullable<ManualRunDto['record_files']>
type Unattached = RecordFiles['unattached'][number]
type FileRecord = Pick<Unattached, 'model' | 'pk'>
type Reason = Unattached['reason']
type Model = Unattached['model']
type Ended = NonNullable<RecordFiles['ended']>

/** Each kind of record as a link and a count name it, with its page in InvenTree’s web app. */
const RECORDS: Record<Model, { one: string; many: string; path: string }> = {
  part: { one: 'Part', many: 'Parts', path: 'part' },
  manufacturerpart: {
    one: 'manufacturer part',
    many: 'manufacturer parts',
    path: 'purchasing/manufacturer-part',
  },
  supplierpart: { one: 'supplier part', many: 'supplier parts', path: 'purchasing/supplier-part' },
  stockitem: { one: 'stock item', many: 'stock items', path: 'stock/item' },
  company: { one: 'company', many: 'companies', path: 'company' },
  purchaseorder: {
    one: 'purchase order',
    many: 'purchase orders',
    path: 'purchasing/purchase-order',
  },
}

const provenanceFiles = (count: number) => `provenance ${count === 1 ? 'file' : 'files'}`

/** The provenance files that can still be sent. A deleted record's can't. */
export const provenanceOwed = ({ unattached }: RecordFiles) =>
  unattached.filter(({ reason }) => reason !== 'record_deleted').length

/** Whether the order's archive can still be sent. */
export const archiveOwed = ({ round_archive: archive }: RecordFiles) =>
  archive !== undefined && !['attached', 'held_already', 'record_deleted'].includes(archive.result)

/** Why the last sending ended with files left, where their own reasons don't say. */
export function endedBecause({ ended, attached, can_attach: again }: RecordFiles) {
  switch (ended) {
    case 'stopped':
      return ' Sending was stopped.'
    case 'cancelled':
      return ` ${PROMISES.provenance_cancelled()}`
    case 'interrupted':
      return ' Sending was interrupted.'
    case 'unavailable':
      return ` The app’s setup ${again ? 'didn’t' : 'doesn’t'} let ${attached ? 'the rest' : 'them'} be sent.`
    case 'not_settled':
      return ' No more were sent while a result of the round wasn’t known.'
    case 'done':
    case 'failed':
    case null:
      return ''
  }
}

/** The one line on a round's provenance files; null while it has none to tell of. */
export function filesLine(files: RecordFiles) {
  const { state, total, attached, waiting_on: reason } = files
  if (total === 0) {
    return null
  }
  const all = `${total} ${provenanceFiles(total)}`
  const counted = attached === total ? all : `${attached} of ${all}`
  if (state === 'waiting') {
    // More may still be due, so no total is given.
    return attached ? `${attached} ${provenanceFiles(attached)} attached so far.` : null
  }
  if (provenanceOwed(files) === 0) {
    return `${counted} attached.`
  }
  switch (state) {
    case 'queued': {
      const queued = reason
        ? `queued, waiting for the ${waitingFor(reason)}`
        : 'queued for the supervised runner'
      return attached ? `${counted} attached; the rest ${queued}.` : `${all} ${queued}.`
    }
    case 'sending':
      return `Attaching ${provenanceFiles(total)}: ${attached} of ${total}.`
    case 'stopping':
      return `Stopping. ${counted} attached.`
    case 'ended':
      return `${counted} attached.${endedBecause(files)}`
  }
}

/** The one thing that can be asked of the files now. */
export function filesOffered(files: RecordFiles): 'attach' | 'stop' | null {
  if (files.can_attach) {
    return 'attach'
  }
  const owed = provenanceOwed(files) > 0 || archiveOwed(files)
  return files.can_stop && files.state !== 'stopping' && owed ? 'stop' : null
}

const it = (one: boolean) => (one ? 'it' : 'them')

/** In the order the list shows them. */
const REASONS: Record<Reason, (one: boolean, ended: Ended | null) => string> = {
  refused: (one) => `InvenTree refused ${it(one)}, though it may have kept ${it(one)}.`,
  not_allowed: (one) =>
    `InvenTree didn’t let the runner’s user read the ${one ? 'record' : 'records'} or attach to ${it(one)}.`,
  not_known: (one) => `It isn’t known whether InvenTree has ${it(one)}.`,
  changed: () => 'What InvenTree has isn’t what was sent, or was deleted there.',
  record_deleted: (one) => PROMISES.provenance_deleted(one),
  // Any other end is on the line itself.
  not_sent: (_one, ended) =>
    ended === 'failed' ? 'Not sent before the last attempt ended.' : 'Not sent.',
}

/** Reasons that leave a file InvenTree may have. */
const MAY_BE_THERE: ReadonlySet<Reason> = new Set([
  'refused',
  'not_allowed',
  'not_known',
  'changed',
])

export const whyNotAttached = (reason: Reason, one: boolean, ended: Ended | null) =>
  REASONS[reason](one, ended)

export const mayBeThere = (reason: Reason) => MAY_BE_THERE.has(reason)

export interface UnattachedFiles {
  summary: string
  groups: { reason: Reason; why: string; files: Unattached[] }[]
  /** What sends the rest. */
  notes: string[]
}

/**
 * What the line opens to: the files that aren't attached under each reason, and what sends them.
 * While more are to be sent, only those whose last try is over. Null when there are none.
 */
export function filesUnattached(files: RecordFiles, cancelled: boolean): UnattachedFiles | null {
  const ended = files.state === 'ended'
  const underway = files.state === 'sending' || files.state === 'stopping'
  // A file on its way reads as not known until its reply is kept.
  const listed = files.unattached.filter(
    ({ reason }) => ended || (reason !== 'not_sent' && !(underway && reason === 'not_known')),
  )
  if (!listed.length) {
    return null
  }
  const groups = (Object.keys(REASONS) as Reason[]).flatMap((reason) => {
    const of = listed.filter((file) => file.reason === reason)
    return of.length
      ? [{ reason, why: whyNotAttached(reason, of.length === 1, files.ended), files: of }]
      : []
  })
  const notes = [
    ...(files.ended === 'stopped' && files.can_attach && !cancelled
      ? [PROMISES.provenance_stopped()]
      : []),
    ...(files.can_attach
      ? [PROMISES.provenance_again(listed.some(({ reason }) => mayBeThere(reason)))]
      : []),
  ]
  const summary = `${ended ? 'Files not attached' : 'Tried and not attached'} · ${listed.length}`
  return { summary, groups, notes }
}

/** The step that makes each company record, and the value it is known by. */
const MADE_WITH: Partial<Record<Model, { kinds: ReadonlySet<string>; by: string }>> = {
  manufacturerpart: { kinds: new Set(['manufacturer', 'add_manufacturer_part']), by: 'MPN' },
  supplierpart: { kinds: new Set(['supplier', 'add_supplier_part']), by: 'SKU' },
  company: { kinds: new Set(['create_company', 'create_manufacturer']), by: 'name' },
  purchaseorder: { kinds: new Set(['create_order']), by: 'supplier_reference' },
}

/** What the page calls a record, where its round or the batch names it. */
function labelOf({ model, pk }: FileRecord, run: ManualRunDto, batch: CaptureSnapshotDto) {
  if (model === 'part') {
    const made = run.part_outputs?.find(({ remote_pks: pks }) => pks.includes(pk))
    const read = batch.observations.findLast((item) => item.model === 'part' && item.pk === pk)
    return made?.label ?? read?.label
  }
  if (model === 'stockitem') {
    return run.operations.find(({ remote_pk: item }) => item === pk)?.lot_label
  }
  const { kinds, by } = MADE_WITH[model]!
  return run.supported_effects?.find(
    ({ kind, remote_pks: pks }) => kinds.has(kind) && pks.includes(pk),
  )?.inputs[by]
}

/** A file's record by its ID and name, with its page in InvenTree; null for one deleted there. */
export function recordShown(record: Unattached, run: ManualRunDto, batch: CaptureSnapshotDto) {
  const { one, path } = RECORDS[record.model]
  const label = labelOf(record, run, batch)
  const id = `${one[0].toUpperCase()}${one.slice(1)} ${record.pk}`
  return {
    name: label ? `${id} · ${label}` : id,
    path: record.reason === 'record_deleted' ? null : `web/${path}/${record.pk}/`,
  }
}

/** What Ready to add says of the files a preparation can attach; null for a plan without them. */
export function plannedFiles(counts: ManualPreviewDto['record_file_counts']) {
  if (!counts) {
    return null
  }
  const total = counts.reduce((sum, { count }) => sum + Number(count), 0)
  if (total === 1) {
    const { one } = RECORDS[counts[0].model]
    return { line: `Also attaches a provenance file to the ${one}.`, kinds: null }
  }
  const kinds = counts.map(({ model, count }) => {
    const { one, many } = RECORDS[model]
    return `${count} ${count === '1' ? one : many}`
  })
  return {
    line: `Also attaches up to ${total} provenance files, one to each record that can have one.`,
    kinds: `They are for ${new Intl.ListFormat('en-GB').format(kinds)}.`,
  }
}
