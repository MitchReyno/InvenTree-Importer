import { randomUUID } from 'node:crypto'
import {
  savedBatchSettings,
  schemas,
  settingsAfter,
  settingsIntent,
  validate,
  type CaptureBatchSettingsChangeDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { AppRefusal, type AppApi } from '#/dev/qualification/app-api.ts'
import { sha256 } from '#/digest.ts'
import { storedZip } from '#/execution/record-files/stored-zip.ts'
import { heldOrder, orderPreparation, orderSteps } from './qualification-orders.ts'
import type { QualificationInventree } from './qualification-inventree.ts'

type Fields = Record<string, any>

interface Batch {
  id: string
  title: string
  revision: number
  mediaRevision: number
  parts: { id: string }[]
  lots: { id: string; label: string; quantity?: string }[]
  /** The settings as the batch's snapshot holds them. */
  defaults: Fields
  settings_intent: Fields | null
  setting_notes: Fields[]
  reference_drafts: Fields[]
  /** The settings that ask for a purchase order, once saved. */
  ordered?: Fields
  /** What the last preparation was of. */
  scope: Fields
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

interface Kept {
  batch: Batch
  run: Fields
  waits: Fields[]
  /** Sends a step of an order's round that is still to be sent. */
  send?: (key: string) => void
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
  /** A fault of the zip on an order: another for each round, or one without the batch’s photos. */
  archive?: 'again' | 'empty'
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
  [/\/reviews$/, 'ManualScope'],
  [/\/preparations$/, 'ManualPrepareScope'],
  [/\/recover$/, 'ManualRecoveryCommand'],
  [/\/approvals$/, 'Approval'],
  [/^\/runs\/[^/]+\/(start|attach-record-files)$/, 'ManualRunCommand'],
]

/**
 * The app as the qualification drives it, writing a started round to the in-memory InvenTree. Only
 * what the drivers read is here; `rounds.integration.test.ts` runs them against the real app.
 */
export function qualificationApp(server: QualificationInventree, options: AppOptions = {}) {
  const batches = new Map<string, Batch>()
  const runs = new Map<string, Kept>()
  const requests: { path: string; body: unknown }[] = []
  const blocked = [...(options.blocked ?? [])]
  let killed = false
  let losesNote = false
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
          kind: 'original',
          digest: file.digest,
          state: 'ready',
          pages: [{ page: 1, width: 640, height: 480 }],
        },
        ...batch.crops
          .filter(({ of }) => of === file)
          .map(({ id, digest }) => ({ id, kind: 'derived', digest })),
      ],
    })),
    derivations: batch.crops.map(({ id, of }) => ({
      state: 'ready',
      recipe: { source_version_id: of.id },
      version_id: id,
    })),
  })

  /** Keeps a save over the settings it replaces, as `settingsSaved` does (`capture.service.ts`). */
  const saveSettings = (batch: Batch, change: Fields) => {
    const next = settingsAfter(
      savedBatchSettings(batch as unknown as CaptureSnapshotDto),
      change as CaptureBatchSettingsChangeDto,
    )
    if ('changed' in next) {
      throw new AppRefusal('/edits', 412, JSON.stringify({ code: 'setting_changed' }))
    }
    const { default_location: location, batch_note, order_note } = next.settings
    const intent = settingsIntent(next.settings)
    batch.defaults = { location }
    batch.settings_intent = { value: intent, default_location_draft: null }
    batch.setting_notes = [
      { scope: 'batch', text: batch_note },
      { scope: 'order', text: order_note },
    ]
    if (intent.purchase_order?.enabled) {
      batch.ordered = { intent, notes: { order: order_note } }
    }
  }

  const edit = (batch: Batch, change: Fields) => {
    batch.revision += 1
    if (change.kind === 'add_part') {
      batch.parts.push({ id: randomUUID() })
    } else if (change.kind === 'add_lot') {
      batch.lots.push({ id: randomUUID(), label: change.label })
    } else if (change.kind === 'lot' && change.quantity) {
      batch.lots.find(({ id }) => id === change.id)!.quantity = change.quantity.value
    } else if (change.kind === 'batch_settings') {
      saveSettings(batch, change)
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
      const { company, sku } = spec.supplier
      make('supplier', 'company/part', { part, supplier: Number(company.pk), SKU: sku })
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
          model_type: 'stockitem',
          model_id: stock,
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
    create_order: 'purchaseorder',
  }

  const owed = (batch: Batch, effects: Fields[]) => [
    ...(batch.existing.length ? [{ model: 'part', pk: batch.part!.value.pk as string }] : []),
    ...effects.flatMap(({ kind, remote_pks: [pk] }) =>
      FILED[kind] && pk ? [{ model: FILED[kind], pk: pk as string }] : [],
    ),
    ...(batch.ordered && !effects.some(({ kind }) => kind === 'create_order')
      ? [{ model: 'purchaseorder', pk: String(heldOrder(server, batch.ordered)!.pk) }]
      : []),
  ]

  const sendFiles = ({ batch, run }: { batch: Batch; run: Fields }, upTo = Infinity) => {
    const files = owed(batch, run.supported_effects)
    const { attached } = run.record_files
    const name = `provenance-${batch.id.slice(0, 8)}-0123456789ab.json`
    const until = Math.min(upTo, files.length)
    for (const { model, pk } of files.slice(attached, until)) {
      server.attach(model, pk, name, Buffer.from('{}'))
    }
    Object.assign(run.record_files, {
      state: 'ended',
      ended: 'done',
      total: files.length,
      attached: until,
    })
  }

  /** Writes a round of the batch's order, stopping where a reply is lost. */
  const startOrder = (kept: Kept, settings: Fields) => {
    const { batch, run } = kept
    const { selected_lot_ids: selected, finishes_order: finishes = false } = batch.scope
    const steps = orderSteps(server, {
      settings,
      part: batch.part!.value.pk,
      finishes,
      lots: batch.lots.flatMap(({ id, quantity }, index) => {
        const photo = (stock: unknown) => {
          const { bytes } = batch.chosen.stockImages[index]!
          return server.attach('stockitem', String(stock), 'photo.png', bytes).pk
        }
        return selected.includes(id) ? [{ id, quantity: Number(quantity), photo }] : []
      }),
    })
    const effects = steps.map(({ kind, operation_key }): Fields => ({
      kind,
      operation_key,
      certainty: 'none',
      remote_pks: [],
      recovery_action: 'resume_effect',
    }))
    const makes = steps.some(({ kind }) => kind === 'create_order')
    kept.send = (key) => {
      const pk = String(steps.find(({ operation_key }) => operation_key === key)!.send())
      const effect = effects.find(({ operation_key }) => operation_key === key)!
      const lost = losesNote && effect.kind === 'order_note'
      Object.assign(effect, {
        certainty: lost ? 'unknown' : 'confirmed',
        remote_pks: lost ? [] : [pk],
        recovery_action: lost ? 'verify_effect' : null,
      })
    }
    run.supported_effects = effects
    for (const { operation_key: key } of effects) {
      kept.send(key)
      if (effects.some(({ certainty }) => certainty === 'unknown')) {
        break
      }
    }
    const { pk } = heldOrder(server, settings)!
    run.round_order = { pk: String(pk) }
    // A round whose zip another round attached sends none (`record-files-read.service.ts`).
    if (makes || options.archive === 'again') {
      const photos = options.archive === 'empty' ? [] : batch.media
      const zip = storedZip(photos.map(({ id, bytes }) => ({ name: id, bytes })))
      server.attach('purchaseorder', String(pk), 'import-archive.zip', zip)
    }
    run.record_files = {
      attached: 0,
      round_archive: { result: makes ? 'attached' : 'held_already' },
    }
    settleOrder(kept)
  }

  const settleOrder = (kept: Kept) => {
    const states = kept.run.supported_effects.map(({ certainty }: Fields) => certainty)
    if (states.includes('unknown')) {
      kept.run.state = 'recovery_required'
      kept.run.record_files.state = 'waiting'
      // The runner ends a request unsent, which is a new revision (`record-files-pass.service.ts`, `endUnsent`).
      kept.waits.push({ revision: kept.run.revision }, { revision: kept.run.revision })
      kept.run.revision = String(Number(kept.run.revision) + 1)
      return
    }
    kept.run.state = states.includes('none') ? 'settled_incomplete' : 'settled_complete'
    sendFilesLater(kept)
  }

  /**
   * Files go out after each settled dispatch, and their end is a new revision
   * (`record-files-pass.service.ts`, `finishRound`). They outlast the next two reads.
   */
  const sendFilesLater = (kept: Kept) => {
    const { revision, record_files: files } = kept.run
    const sending = { revision, record_files: { ...files, state: 'sending', ended: null } }
    kept.waits.push(sending, sending)
    sendFiles(kept)
    kept.run.revision = String(Number(revision) + 1)
  }

  const recover = (
    kept: Kept,
    { effect_key: named, effect_keys: resumed = [], answer }: Fields,
  ) => {
    for (const effect of kept.run.supported_effects) {
      if (effect.operation_key === named) {
        const remote_pks = [answer.remote_pk]
        Object.assign(effect, { certainty: 'confirmed', remote_pks, recovery_action: null })
      } else if (resumed.includes(effect.operation_key)) {
        kept.send!(effect.operation_key)
      }
    }
    settleOrder(kept)
  }

  const start = (id: string) => {
    const kept = runs.get(id)!
    const { batch, run } = kept
    run.record_files = { attached: 0 }
    if (batch.ordered) {
      run.dispatch_state = 'finished'
      startOrder(kept, batch.ordered)
      return
    }
    run.supported_effects = apply(batch)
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
        defaults: { location: { mode: 'unset' } },
        settings_intent: null,
        setting_notes: [],
        reference_drafts: [],
        scope: {},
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
      // `run-commands.service.ts`.
      if (runs.get(id)!.run.revision !== body.expected_run_revision) {
        throw new AppRefusal(path, 412, JSON.stringify({ code: 'revision_conflict' }))
      }
      if (action === 'start') {
        start(id)
      } else if (action === 'recover') {
        recover(runs.get(id)!, body)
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
        batch.scope = body
        const order = batch.ordered && orderPreparation(server, batch.ordered, batch.part!.value.pk)
        const codes = blocked.shift() ?? (order?.blocked ? [order.blocked] : undefined)
        return codes
          ? { status: 'blocked', issues: codes.map((code) => ({ code })) }
          : { status: 'prepared', preparation: { ...preview(id, body), order_plan: order?.plan } }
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
    /** Loses the reply to an order's note, which the operator must then name before resuming the rest. */
    loseNotes(on: boolean) {
      losesNote = on
    },
  }
}
