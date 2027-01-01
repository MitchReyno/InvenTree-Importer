import { randomUUID } from 'node:crypto'
import { schemas, validate } from '@invimport/contracts'
import { AppRefusal, type AppApi } from '#/dev/qualification/app-api.ts'
import { sha256 } from '#/digest.ts'
import type { QualificationInventree } from './qualification-inventree.ts'

type Fields = Record<string, any>

interface Batch {
  id: string
  title: string
  revision: number
  mediaRevision: number
  parts: { id: string }[]
  lots: { id: string; label: string }[]
  /** The changes that say what the round writes. */
  part?: Fields
  drafts: Fields[]
  existing: Fields[]
  media: StoredFile[]
  crops: (StoredFile & { of: StoredFile })[]
  /** What was confirmed for InvenTree, each lot's stock photo in turn. */
  chosen: { partImage?: StoredFile; stockImages: StoredFile[]; datasheet?: StoredFile }
}

interface StoredFile {
  id: string
  digest: string
  bytes: Buffer
}

export interface AppOptions {
  /** What preparation answers before the lots are ready, first to last. */
  blocked?: string[][]
  /** Reads of a run between it being started and settling. */
  waits?: Fields[]
  /** The files attached when the apply child is killed; without it every file is sent at once. */
  crashAfter?: number
  /** Whether a killed child leaves a second copy on the record it was sending. */
  duplicate?: boolean
  /** Sends each photo as it was uploaded, not the crop of it that was confirmed. */
  uncropped?: boolean
  /** Requests naming a revision that find another edit landed since it was read, by path. */
  races?: { on: RegExp; times: number }
}

/** The contract the app's routes hold each request to. */
const BODIES: [RegExp, keyof typeof schemas][] = [
  [/^\/batches$/, 'BatchCreate'],
  [/\/agents\/pause$/, 'AgentPauseUpdate'],
  [/\/edits$/, 'CaptureEdit'],
  [/\/observations$/, 'CaptureObserve'],
  [/\/media\/commands$/, 'MediaEdit'],
  [/\/(reviews|preparations)$/, 'ManualScope'],
  [/\/approvals$/, 'Approval'],
  [/^\/runs\/[^/]+\/(start|attach-record-files)$/, 'ManualRunCommand'],
]

/**
 * The app as the qualification drives it, writing a started round to the in-memory InvenTree. Only
 * what the drivers read is here; `rounds.integration.test.ts` runs them against the real app.
 */
export function qualificationApp(server: QualificationInventree, options: AppOptions = {}) {
  const batches = new Map<string, Batch>()
  const runs = new Map<string, { batch: Batch; run: Fields; waits: Fields[] }>()
  const requests: { path: string; body: unknown }[] = []
  const blocked = [...(options.blocked ?? [])]
  let killed = false
  let races = options.races?.times ?? 0

  /** Refuses a revision that isn't the one held now: `lockedCapture`, `lockMediaBatch`. */
  const requireRevision = (path: string, batch: Batch, expected: unknown, media = false) => {
    const held = media ? 'mediaRevision' : 'revision'
    if (races && options.races!.on.test(path)) {
      races -= 1
      batch[held] += 1
    }
    if (String(batch[held]) !== expected) {
      throw new AppRefusal(path, 412, JSON.stringify({ code: 'revision_conflict' }))
    }
  }

  const stored = (bytes: Buffer): StoredFile => ({
    id: randomUUID(),
    digest: sha256(bytes).toString('hex'),
    bytes,
  })

  const upload = (batch: Batch, bytes: Buffer) => {
    batch.mediaRevision += 1
    const file = stored(bytes)
    batch.media.push(file)
    return file
  }

  /** Makes each confirmed crop at once, as the media worker does (`select_images`). */
  const choose = (batch: Batch, change: Fields) => {
    const uploaded = (version: unknown) => batch.media.find(({ id }) => id === version)!

    const crop = (recipe: Fields) => {
      const of = uploaded(recipe.source_version_id)
      const made = { ...stored(Buffer.concat([Buffer.from('crop of '), of.bytes])), of }
      batch.crops.push(made)
      return options.uncropped ? of : made
    }
    if (change.kind === 'select_images') {
      batch.chosen.partImage = change.part_image ? crop(change.part_image) : undefined
      batch.chosen.stockImages.push(crop(change.stock_images[0]))
    } else if (change.kind === 'select_attachment') {
      batch.chosen.datasheet = uploaded(change.version_id)
    }
  }

  const snapshot = (batch: Batch) => ({
    batch_id: batch.id,
    revision: String(batch.mediaRevision),
    evidence: batch.media.map((file) => ({
      id: file.id,
      versions: [
        {
          id: file.id,
          digest: file.digest,
          state: 'ready',
          pages: [{ page: 1, width: 640, height: 480 }],
        },
        ...batch.crops.filter(({ of }) => of === file).map(({ id, digest }) => ({ id, digest })),
      ],
    })),
    derivations: batch.crops.map(({ id, of }) => ({
      state: 'ready',
      recipe: { source_version_id: of.id },
      version_id: id,
    })),
  })

  const edit = (batch: Batch, change: Fields) => {
    batch.revision += 1
    if (change.kind === 'add_part') {
      batch.parts.push({ id: randomUUID() })
    } else if (change.kind === 'add_lot') {
      batch.lots.push({ id: randomUUID(), label: change.label })
    } else if (change.kind === 'catalogue_draft') {
      batch.drafts = change.drafts
    } else if (change.kind === 'part') {
      batch.part = change.choice
    } else if (/^confirm_/.test(change.kind)) {
      batch.existing.push(change)
    }
    return { ...batch, revision: String(batch.revision) }
  }

  const preview = (id: string, { selected_lot_ids }: Fields) => ({
    id,
    selected_lot_ids,
    plan_sha256: 'a'.repeat(64),
    review_fingerprint: 'b'.repeat(64),
    target_revision: '1',
  })

  /** Writes the batch's round, and returns its effects. */
  const apply = (batch: Batch) => {
    const effects: Fields[] = []
    const did = (kind: string, pk: unknown) => {
      effects.push({ kind, certainty: 'confirmed', remote_pks: [String(pk)] })
    }
    const make = (kind: string, path: string, fields: Fields) => {
      const { pk } = server.add(path, fields)
      did(kind, pk)
      return pk
    }
    const attach = (kind: string, model: string, pk: unknown, name: string, bytes: Buffer) => {
      did(kind, server.attach(model, String(pk), name, bytes).pk)
    }
    const { partImage, stockImages, datasheet: pdf } = batch.chosen
    const spec = batch.part!.spec
    let part = batch.part!.value?.pk
    if (spec) {
      const value = (kind: string) => batch.drafts.find((draft) => draft.kind === kind)!.value
      const { name, parent } = value('category')
      const category = make('create_category', 'part/category', { name, parent: Number(parent.pk) })
      const [parameter] = spec.parameters
      const template = Number(parameter.template.pk)
      make('create_category_link', 'part/category/parameters', { category, template })
      const maker = make('create_manufacturer', 'company', {
        name: value('manufacturer').name,
        is_manufacturer: true,
      })
      const image = '/media/part_images/part.png'
      server.files.set(image, partImage!.bytes)
      part = make('create_part', 'part', { name: spec.name, category, tags: spec.tags, image })
      did('part_image', part)
      make('parameter', 'parameter', { model_id: part, template, data: parameter.value })
      const makerPart = make('manufacturer', 'company/part/manufacturer', {
        part,
        manufacturer: maker,
        MPN: spec.manufacturer.mpn,
      })
      make('supplier', 'company/part', { part, SKU: spec.supplier.sku })
      attach('part_attachment', 'part', part, 'datasheet.pdf', pdf!.bytes)
      attach('manufacturer_datasheet', 'manufacturerpart', makerPart, 'datasheet.pdf', pdf!.bytes)
    }
    for (const { kind, role, choice, value } of batch.existing) {
      if (kind === 'confirm_fill') {
        const row = server
          .table('parameter')
          .find((each) => String(each.model_id) === String(part))!
        row.data = value
        did('parameter_change', row.pk)
      } else if (role === 'manufacturer') {
        const fields = { part: Number(part), MPN: choice.number }
        make('add_manufacturer_part', 'company/part/manufacturer', fields)
      } else {
        const fields = { part: Number(part), SKU: choice.number }
        make('add_supplier_part', 'company/part', fields)
      }
    }
    for (const [index] of batch.lots.entries()) {
      const stock = make('create_stock', 'stock', {
        batch: '2419',
        packaging: 'Tube, sealed',
        tags: ['surplus'],
        barcode_hash: 'a'.repeat(32),
        purchase_price: 0,
        purchase_price_currency: 'AUD',
      })
      did('link_stock_barcode', stock)
      attach('stock_attachment', 'stockitem', stock, 'photo.png', stockImages[index]!.bytes)
      if (spec) {
        did('stock_tags', stock)
        make('stock_note', 'note', {
          title: 'Import notes',
          content: '<p>Bent lead &lt; 5 mm &amp; marked</p>',
        })
      }
    }
    return effects
  }

  const FILED: Record<string, string> = {
    create_part: 'part',
    manufacturer: 'manufacturerpart',
    add_manufacturer_part: 'manufacturerpart',
    supplier: 'supplierpart',
    add_supplier_part: 'supplierpart',
    create_stock: 'stockitem',
    create_manufacturer: 'company',
  }

  const owed = (batch: Batch, effects: Fields[]) => [
    ...(batch.existing.length ? [{ model: 'part', pk: batch.part!.value.pk as string }] : []),
    ...effects.flatMap(({ kind, remote_pks: [pk] }) =>
      FILED[kind] ? [{ model: FILED[kind], pk: pk as string }] : [],
    ),
  ]

  const sendFiles = ({ batch, run }: { batch: Batch; run: Fields }, upTo = Infinity) => {
    const files = owed(batch, run.supported_effects)
    const { attached } = run.record_files
    const name = `provenance-${batch.id.slice(0, 8)}-0123456789ab.json`
    const until = Math.min(upTo, files.length)
    for (const { model, pk } of files.slice(attached, until)) {
      server.attach(model, pk, name, Buffer.from('{}'))
    }
    run.record_files = { state: 'ended', ended: 'done', total: files.length, attached: until }
  }

  const start = (id: string) => {
    const kept = runs.get(id)!
    const { batch, run } = kept
    run.supported_effects = apply(batch)
    run.record_files = { attached: 0 }
    Object.assign(run, { state: 'settled_complete', dispatch_state: 'finished' })
    if (options.crashAfter === undefined) {
      sendFiles(kept)
    } else {
      sendFiles(kept, options.crashAfter)
      Object.assign(run.record_files, { state: 'sending', ended: null })
    }
  }

  const post = (path: string, body: Fields): unknown => {
    const [, contract] = BODIES.find(([route]) => route.test(path))!
    validate(contract, body)
    const [, kind, id, action] = /^\/(\w+)(?:\/([\w-]+)\/(.+))?$/.exec(path)!
    if (!id) {
      // Replies with its title, as `create` does (`capture.service.ts`, `summary`).
      const batch = {
        id: randomUUID(),
        title: body.title,
        revision: 1,
        mediaRevision: 1,
        parts: [],
        lots: [],
      }
      const chosen = { stockImages: [] }
      batches.set(batch.id, { ...batch, drafts: [], existing: [], media: [], crops: [], chosen })
      return batch
    }
    if (kind === 'preparations') {
      const runId = randomUUID()
      const batch = batches.get(id)!
      const run = { run_id: runId, batch_id: batch.id, revision: '1', state: 'queued' }
      runs.set(runId, { batch, run, waits: [...(options.waits ?? [])] })
      return { run_id: runId }
    }
    if (kind === 'runs') {
      if (action === 'start') {
        start(id)
      } else {
        const kept = runs.get(id)!
        sendFiles(kept)
      }
      return {}
    }
    const batch = batches.get(id)!
    switch (action) {
      case 'edits':
        requireRevision(path, batch, body.expected_revision)
        return edit(batch, body.change)
      case 'observations':
        return { id: randomUUID(), target_context_id: randomUUID(), ...body }
      case 'reviews':
        requireRevision(path, batch, body.expected_batch_revision)
        return { reviewed_subject_ids: [] }
      case 'media/commands':
        requireRevision(path, batch, body.expected_revision, true)
        batch.mediaRevision += 1
        choose(batch, body.change)
        return snapshot(batch)
      case 'preparations': {
        requireRevision(path, batch, body.expected_batch_revision)
        const codes = blocked.shift()
        return codes
          ? { status: 'blocked', issues: codes.map((code) => ({ code })) }
          : { status: 'prepared', preparation: preview(id, body) }
      }
      default:
        return snapshot(batch)
    }
  }

  const app: AppApi = {
    async get<T>(path: string) {
      const [, kind, id, action] = /^\/(\w[\w-]*)(?:\/([\w-]+)(?:\/(.+))?)?$/.exec(path)!
      if (kind === 'connection-status') {
        return {
          target: { kind: 'configured', writes: 'local_inventree', state: 'reachable' },
        } as T
      }
      if (kind === 'runs') {
        const { run, waits } = runs.get(id!)!
        return structuredClone({ ...run, ...waits.shift() }) as T
      }
      const batch = batches.get(id!)!
      return (action ? snapshot(batch) : { ...batch, revision: String(batch.revision) }) as T
    },
    async send<T>(path: string, body: unknown) {
      requests.push({ path, body })
      return post(path, body as Fields) as T
    },
    async upload<T>(batchId: string, revision: string, _label: string, bytes: Buffer) {
      requireRevision('/media/originals', batches.get(batchId)!, revision, true)
      const { id } = upload(batches.get(batchId)!, bytes)
      return { evidence_id: id, version: { id } } as T
    },
  }

  return {
    app,
    requests,
    /** What the runner does when its apply child is killed while it sends files. */
    kill() {
      killed = true
      for (const { batch, run } of runs.values()) {
        if (run.record_files?.state === 'sending') {
          Object.assign(run.record_files, { state: 'ended', ended: 'interrupted' })
          if (options.duplicate) {
            const [first] = owed(batch, run.supported_effects)
            const name = `provenance-${batch.id.slice(0, 8)}-0123456789ab.json`
            server.attach(first!.model, first!.pk, name, Buffer.from('{}'))
          }
        }
      }
    },
    wasKilled: () => killed,
  }
}
