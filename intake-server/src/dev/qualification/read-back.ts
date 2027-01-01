import type { ManualRunDto, MediaSnapshotDto } from '@invimport/contracts'
import { RECORD_FILE_MODELS } from '#/execution/record-files/model.ts'
import { newestAttachmentsPath } from '#/inventory/transport.ts'
import type { AppApi } from './app-api.ts'
import { digestOf, record, rows, type InventreeUser } from './inventree-user.ts'
import type { ChosenVersions } from './lot-files.ts'
import type { QualificationReport } from './report.ts'

type EffectKind = NonNullable<ManualRunDto['supported_effects']>[number]['kind']
type RecordFileModel = (typeof RECORD_FILE_MODELS)[number]

/** Where InvenTree keeps what each kind of effect made or changed. */
const PATHS: Partial<Record<EffectKind, string>> = {
  create_category: 'part/category',
  create_category_link: 'part/category/parameters',
  create_manufacturer: 'company',
  create_part: 'part',
  create_stock: 'stock',
  manufacturer: 'company/part/manufacturer',
  add_manufacturer_part: 'company/part/manufacturer',
  supplier: 'company/part',
  add_supplier_part: 'company/part',
  parameter: 'parameter',
  parameter_change: 'parameter',
  stock_note: 'note',
  part_attachment: 'attachment',
  manufacturer_datasheet: 'attachment',
  stock_attachment: 'attachment',
  create_order: 'order/po',
  order_note: 'note',
  create_order_line: 'order/po-line',
  issue_order: 'order/po',
  complete_order: 'order/po',
}

/** The records a round's provenance files go on, by the effect that wrote to them. */
const FILED: Partial<Record<EffectKind, RecordFileModel>> = {
  create_part: 'part',
  manufacturer: 'manufacturerpart',
  add_manufacturer_part: 'manufacturerpart',
  supplier: 'supplierpart',
  add_supplier_part: 'supplierpart',
  create_stock: 'stockitem',
  create_manufacturer: 'company',
  create_order: 'purchaseorder',
}

export const effectsOf = (run: ManualRunDto, kind: EffectKind) =>
  (run.supported_effects ?? []).filter((effect) => effect.kind === kind)

/** The one record an effect of the run made or changed, as InvenTree holds it now. */
export async function readEffect(user: InventreeUser, run: ManualRunDto, kind: EffectKind) {
  const pk = effectsOf(run, kind)[0]?.remote_pks[0]
  if (!pk) {
    throw new Error(`the run has no ${kind}`)
  }
  const query = kind === 'create_part' || kind === 'create_stock' ? '?tags=true' : ''
  const reply = await user.get(`/api/${PATHS[kind]}/${pk}/${query}`)
  return record(reply, 200, `reading the ${kind}`)
}

/** The given fields alone, so an expectation needn't list the rest. */
export const only = (fields: Record<string, unknown>, names: string[]) =>
  Object.fromEntries(names.map((name) => [name, fields[name]]))

/** Everything the round was to do is confirmed, and nothing else was done. */
export function checkRun(report: QualificationReport, run: ManualRunDto, kinds: EffectKind[]) {
  report.check('the round is complete', 'settled_complete', run.state)
  report.check(
    'what it wrote is confirmed',
    kinds.map((kind) => `${kind} confirmed`).sort(),
    (run.supported_effects ?? []).map(({ kind, certainty }) => `${kind} ${certainty}`).sort(),
  )
}

/** Each picture and PDF of the round downloads as the version chosen for it, with both tokens. */
export async function checkMedia(
  report: QualificationReport,
  app: AppApi,
  users: Record<'writer' | 'reader', InventreeUser>,
  run: ManualRunDto,
  { partImage, stockImage, datasheet }: ChosenVersions,
) {
  const media = await app.get<MediaSnapshotDto>(`/batches/${run.batch_id}/media`)
  const versions = media.evidence.flatMap((evidence) => evidence.versions)
  const chosen = {
    part_image: partImage,
    stock_attachment: stockImage,
    part_attachment: datasheet,
    manufacturer_datasheet: datasheet,
  }
  const paths = new Map<keyof typeof chosen, unknown>()
  for (const kind of ['part_attachment', 'manufacturer_datasheet', 'stock_attachment'] as const) {
    if (effectsOf(run, kind).length) {
      paths.set(kind, (await readEffect(users.writer, run, kind)).attachment)
    }
  }
  if (effectsOf(run, 'part_image').length) {
    paths.set('part_image', (await readEffect(users.writer, run, 'create_part')).image)
  }
  for (const [kind, path] of paths) {
    const approved = versions.find(({ id }) => id === chosen[kind])?.digest ?? 'no version chosen'
    for (const [who, user] of Object.entries(users)) {
      const { status, bytes } = await user.get(String(path))
      report.check(
        `the ${kind} downloads with the approved bytes, as the ${who}`,
        { status: 200, digest: approved },
        { status, digest: digestOf(bytes) },
      )
    }
  }
}

/**
 * Each record the round wrote to has exactly one provenance file, whole and readable. `existing` are
 * those InvenTree had before the round: a step on one names what it made, not the record. Each has
 * one file more for every earlier round of the batch that wrote to it.
 */
export async function checkProvenance(
  report: QualificationReport,
  users: Record<'writer' | 'reader', InventreeUser>,
  run: ManualRunDto,
  existing: { model: RecordFileModel; pk: string; earlier?: number }[] = [],
) {
  const files = run.record_files
  report.check(
    'the app says every provenance file is attached',
    { ended: 'done', unattached: 0 },
    { ended: files?.ended ?? null, unattached: (files?.total ?? 0) - (files?.attached ?? 0) },
  )
  const records = [...existing, ...recordsOf(run).map((each) => ({ ...each, earlier: 0 }))]
  report.check('it counts the records the round wrote to', records.length, files?.total)
  for (const { model, pk, earlier = 0 } of records) {
    const attached = await provenanceOn(users.writer, run, model, pk)
    report.check(`one provenance file a round on ${model} ${pk}`, earlier + 1, attached.length)
    for (const path of attached) {
      const copies = await Promise.all(Object.values(users).map((user) => user.get(path)))
      report.check(
        `it downloads the same with both tokens, as JSON, from ${model} ${pk}`,
        { status: [200, 200], same: true, json: true },
        {
          status: copies.map(({ status }) => status),
          same: digestOf(copies[0]!.bytes) === digestOf(copies[1]!.bytes),
          json: copies[0]!.body !== null,
        },
      )
    }
  }
}

/** The records the round made that get a provenance file. */
export function recordsOf(run: ManualRunDto) {
  return (run.supported_effects ?? []).flatMap(({ kind, remote_pks }) => {
    const model = FILED[kind]
    return model ? remote_pks.map((pk) => ({ model, pk })) : []
  })
}

/** Where the round's provenance files on a record are. */
export async function provenanceOn(
  user: InventreeUser,
  { batch_id }: Pick<ManualRunDto, 'batch_id'>,
  model: RecordFileModel,
  pk: string,
) {
  const name = `provenance-${batch_id.slice(0, 8)}-`
  const listed = rows(await user.get(newestAttachmentsPath(model, pk)), `files on ${model} ${pk}`)
  return listed
    .map(({ attachment }) => String(attachment))
    .filter((path) => path.slice(path.lastIndexOf('/') + 1).startsWith(name))
}
