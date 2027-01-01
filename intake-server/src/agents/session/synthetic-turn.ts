import { sha256 } from '#/digest.ts'
import { automationRequested, evidenceNotes } from '#/capture/context-input.ts'
import { syntheticLeadTurn } from './synthetic-lead/synthetic-lead.ts'
import { decodeMediaInputs } from '#/media/input-manifest.ts'
import type { SessionDriverContext } from './session-runner.service.ts'
import type { SessionTurn } from './session-adapters.ts'
import {
  tagKey,
  type MatchLotDto,
  type OutputPatchDto,
  type ProcessingInputV7Dto,
  type TagLookupDto,
} from '@invimport/contracts'
import { pinsOf } from '#/processing/match/identity.service.ts'
import { stageModeOf } from '#/processing/match/modes.service.ts'
import { IntakeError } from '#/errors/intake-error.ts'

export interface SyntheticResult {
  ok: boolean
  pages?: { page: number; width: number; height: number }[]
  /** Present only when the fetch gave the session an image of that page. */
  delivered?: { page: number }
  items?: {
    id: string
    seq: string
    kind: string
    payload?: Record<string, unknown>
    /** In a lot group's read, the lot the item is about. */
    lot_id?: string
  }[]
  /** read_inbox in a lot group: acknowledges this read's items when passed back. */
  read_token?: string
  /** read_lot: one page of the session's brief. */
  brief?: { revision: string; entries: unknown[]; next_page_token: string | null }
  /** fetch_evidence: the exact source to cite once the image was delivered. */
  source?: Record<string, unknown>
  /** read_tags: the tags InvenTree has. */
  tags?: TagLookupDto
  /** A refused call's code. */
  error?: string
  /** preview_images: each crop as it would be derived, or why it was refused. */
  crops?: { state: string }[]
}

/**
 * One question in two related steps about the lot's count, so the stepped form and its effects
 * can be exercised without touching the lot's identity.
 */
export function syntheticQuestion(subjectId: string) {
  return {
    schema_version: 'bench-intake-question/2',
    subject_id: subjectId,
    reason: 'The synthetic session cannot count the lot or see how it is packed.',
    fields: ['quantity'],
    title: 'How many, and how they are packed',
    steps: [
      {
        id: 'left',
        prompt: 'How many items are in this lot?',
        assumption: 'Treating the lot as one item until answered.',
        answer: { kind: 'number' },
      },
      {
        id: 'packing',
        prompt: 'How are they packed?',
        assumption: 'Loose in a bag.',
        answer: {
          kind: 'choice',
          options: [
            { id: 'bag', label: 'Loose in a bag' },
            { id: 'reel', label: 'On a reel', detail: 'Count from the reel label.' },
          ],
          other: true,
        },
      },
    ],
  }
}

/**
 * A picture of the lot's first photo for the synthetic question: the session fetches the photo,
 * so its first page is delivered, and shows the middle half of it with one box. None when the
 * session has no photo, the fetch is refused, or the host gives page sizes without an image.
 */
async function syntheticFigures(
  manifest: SessionDriverContext['manifest'],
  call: (name: string, args: Record<string, unknown>) => Promise<SyntheticResult>,
) {
  const photo = decodeMediaInputs(
    Buffer.from(manifest.media.manifest, 'utf8'),
    Buffer.from(manifest.media.sha256, 'hex'),
  ).versions[0]
  if (!photo) {
    return undefined
  }
  const fetched = await call('fetch_evidence', {
    evidence_id: photo.evidenceId,
    version_id: photo.versionId,
  })
  const page = fetched.pages?.find((item) => item.page === fetched.delivered?.page)
  if (!fetched.ok || !page) {
    return undefined
  }
  const width = Math.max(1, Math.floor(page.width / 2))
  const height = Math.max(1, Math.floor(page.height / 2))
  return [
    {
      source: {
        kind: 'evidence_page',
        evidence_id: photo.evidenceId,
        version_id: photo.versionId,
        page: page.page,
      },
      view: {
        region: { x: Math.floor(page.width / 4), y: Math.floor(page.height / 4), width, height },
        quarter_turns: 0,
        straighten_millidegrees: 0,
      },
      marks: [{ kind: 'box', geometry: { x: 2500, y: 2500, width: 5000, height: 5000 } }],
      caption: 'The lot, as the session sees it',
      why: 'Count the items inside the box.',
    },
  ]
}

/** What a brief read gives the turn: its first status line, and what the lot's entries say now. */
interface BriefRead {
  text: string
  /** The reference of the lot's quantity. */
  quantityRef?: string
  /** The mode Match's decision gives Research. */
  mode?: string
  /** The proposals the lot's identity is made of now. */
  identity?: readonly string[]
}

/** What the `values` and `match` entries on one page of the brief give, where it has them. */
function lotNow(entries: readonly unknown[]): Omit<BriefRead, 'text'> {
  const quantity = (entries as { kind?: string; values?: { field: string; ref: string }[] }[])
    .find((entry) => entry.kind === 'values')
    ?.values?.find((value) => value.field === 'quantity')
  const match = (entries as { kind?: string; match?: Partial<MatchLotDto> }[]).find(
    (entry) => entry.kind === 'match',
  )?.match
  const outcome = match?.outcome
  const mode = outcome && stageModeOf(outcome, 'research')?.mode
  return {
    ...(quantity ? { quantityRef: quantity.ref } : {}),
    ...(mode ? { mode } : {}),
    ...(match?.identity ? { identity: pinsOf(match.identity) } : {}),
  }
}

/**
 * A lot session reads its lot's current brief to the last page, and says what it read in its
 * first status line.
 */
async function syntheticBriefRead(
  manifest: SessionDriverContext['manifest'],
  call: (name: string, args: Record<string, unknown>) => Promise<SyntheticResult>,
): Promise<BriefRead | undefined> {
  if (!manifest.subject_id) {
    return undefined
  }
  let args: Record<string, unknown> = { lot_id: manifest.subject_id }
  let entries = 0
  let revision = ''
  let now: Omit<BriefRead, 'text'> = {}
  for (;;) {
    const read = await call('read_lot', args)
    if (!read.ok || !read.brief) {
      return { text: 'Could not read the brief' }
    }
    revision = read.brief.revision
    entries += read.brief.entries.length
    now = { ...now, ...lotNow(read.brief.entries) }
    if (!read.brief.next_page_token) {
      return { text: `Read the brief at revision ${revision}: ${entries} entries`, ...now }
    }
    args = { lot_id: manifest.subject_id, page_token: read.brief.next_page_token }
  }
}

/** The part of a Research output the scripted session redoes when it keeps one. */
const KEPT_RESEARCH_PATCH: OutputPatchDto = [
  { op: 'set', path: ['summary'], value: 'Synthetic research, kept for the new identity.' },
]

type Call = (name: string, args: Record<string, unknown>) => Promise<SyntheticResult>
type LotInput = Extract<ProcessingInputV7Dto, { subject_id: string }>

/**
 * The lot's first photo as a citation: fetched, so the driver hands its image over and releases
 * the view; none when no image was delivered.
 */
async function deliveredPhoto(manifest: SessionDriverContext['manifest'], call: Call) {
  const photo = decodeMediaInputs(
    Buffer.from(manifest.media.manifest, 'utf8'),
    Buffer.from(manifest.media.sha256, 'hex'),
  ).versions[0]
  if (!photo) {
    return undefined
  }
  const fetched = await call('fetch_evidence', {
    evidence_id: photo.evidenceId,
    version_id: photo.versionId,
  })
  return fetched.ok && fetched.delivered && fetched.source ? fetched.source : undefined
}

/**
 * What the delivered note scripts for identify mode: `MPN=…`, `MAKER=…` (underscores for spaces)
 * and `ALIAS=…`, a house number. Without an MPN the amendment is unresolved.
 */
function scriptedIdentity(text: string) {
  const token = (name: string) => new RegExp(`\\b${name}=(\\S+)`).exec(text)?.[1]

  const mpn = token('MPN')
  const maker = token('MAKER')?.replace(/_/g, ' ')
  const alias = token('ALIAS')
  return { mpn, maker, alias }
}

const SYNTHETIC_TAG = 'Synthetic'

/** One suggested tag when Auto tags is on, in InvenTree's spelling when it has it. */
async function suggestedTags(
  manifest: SessionDriverContext['manifest'],
  source: object,
  call: Call,
) {
  if (!automationRequested(manifest)) {
    return {}
  }
  const read = await call('read_tags', { search: SYNTHETIC_TAG })
  if (!read.ok) {
    return {}
  }
  const known = read.tags?.state === 'searched' ? read.tags.names : []
  const key = tagKey(SYNTHETIC_TAG)
  const name = known.find((own) => tagKey(own) === key) ?? SYNTHETIC_TAG
  return { tags: [{ name, sources: [source], confidence: 'medium' }] }
}

/** The mode of the newest `match` item among the items read, which the session acknowledges. */
function deliveredMode(items: NonNullable<SyntheticResult['items']>) {
  for (const item of [...items].reverse()) {
    const changes = (item.payload?.changes ?? []) as { kind?: string; mode?: { mode?: string } }[]
    const match = changes.find((change) => change.kind === 'match' && change.mode)
    if (item.kind === 'revision' && match?.mode?.mode) {
      return { seq: item.seq, mode: match.mode.mode }
    }
  }
  return undefined
}

type InboxChange = {
  kind?: string
  lot_id?: string
  question_id?: string
  proposal_id?: string
  proposal_kind?: string
}

function changesOf(items: NonNullable<SyntheticResult['items']>) {
  return items.flatMap((item) => (item.payload?.changes ?? []) as InboxChange[])
}

/** The lots the group no longer holds, or must stop work on: no decision item has followed a hold. */
function withoutWork(items: NonNullable<SyntheticResult['items']>) {
  const changes = changesOf(items)
  // A decision item says what the lot's identity is now.
  const decided = new Set(
    changes.flatMap((change) => (change.kind === 'identity' ? [change.lot_id] : [])),
  )
  return new Set(
    changes.flatMap((change) =>
      change.kind === 'lot_left' || (change.kind === 'identity_hold' && !decided.has(change.lot_id))
        ? [change.lot_id]
        : [],
    ),
  )
}

/**
 * Keeps the output the newest decision item lists, with the patch given: whether it did. One that
 * relied on something else that changed is published anew instead, as any other output is.
 */
async function keptListed(
  items: NonNullable<SyntheticResult['items']>,
  kind: 'research/1' | 'images/1',
  call: Call,
  patch?: OutputPatchDto,
) {
  const listed = items
    .map((item) => changesOf([item]))
    .filter((changes) => changes.some((change) => change.kind === 'identity'))
    .at(-1)
    ?.find((change) => change.kind === 'proposal' && change.proposal_kind === kind)
  if (!listed) {
    return false
  }
  const kept = await call('keep_output', {
    proposal_id: listed.proposal_id,
    ...(patch ? { patch } : {}),
  })
  if (!kept.ok && kept.error !== 'stale') {
    throw new SyntheticRefusal('synthetic_keep_refused', kept.error)
  }
  return kept.ok
}

/** Closes the first of the session's own questions a decision item lists, as made redundant. */
async function closeListedQuestion(items: NonNullable<SyntheticResult['items']>, call: Call) {
  const listed = changesOf(items).find((change) => change.kind === 'open_question')
  if (listed) {
    await call('close_question', { question_id: listed.question_id, reason: 'redundant' })
  }
}

/**
 * A Research session's typed output, in the mode it works in: in identify mode an identity
 * amendment, resolved from what the delivered note scripts or else unresolved; otherwise
 * `research/1` from the delivered note, with only notes in gaps mode since the note names no
 * datasheet or parameter. An earlier `research/1` a decision item lists is patched and kept
 * instead. Images publishes its recipes with its own tool, so it publishes nothing
 * here.
 */
async function publishStageOutput(
  manifest: SessionDriverContext['manifest'],
  note: { id: string; text: string },
  items: NonNullable<SyntheticResult['items']>,
  call: Call,
  {
    delivered,
    brief,
  }: {
    /** A mode a `match` item gave the session, which it has acknowledged. */
    delivered?: string
    /** The lot's current brief, whose quantity the note's text may state. */
    brief?: BriefRead
  },
) {
  if (manifest.stage !== 'research') {
    return
  }
  const lot = manifest as LotInput
  const source = {
    kind: 'note',
    note_id: note.id,
    text_sha256: sha256(Buffer.from(note.text, 'utf8')).toString('hex'),
  }
  const photo = await deliveredPhoto(manifest, call)
  const sources = [source, ...(photo ? [photo] : [])]
  const relies_on = {
    fields: ['identity'],
    sources: [
      ...sources,
      ...(brief?.identity ?? lot.pinned_proposal_ids).map((id) => ({
        kind: 'proposal',
        proposal_id: id,
      })),
      ...items.map((item) => ({ kind: 'inbox_item', inbox_item_id: item.id })),
    ],
  }
  const base = { subject_id: lot.subject_id, sources, relies_on }
  // A resumed session works in the mode an earlier turn acknowledged, which its brief still gives.
  const mode = delivered ?? brief?.mode ?? lot.match.mode.mode
  if (mode === 'identify') {
    // Any delivered note may script the identity, such as the photo's.
    const script =
      evidenceNotes(manifest.notes, manifest.batch_id).find((entry) => /\bMPN=/.test(entry.text)) ??
      note
    const scripted = scriptedIdentity(script.text)
    const resolved = scripted.mpn
      ? {
          summary: `The note identifies the item as ${scripted.mpn}.`,
          resolution: 'resolved',
          mpn: scripted.mpn,
          mpn_evidence: { confidence: 'medium', sources: [source] },
          ...(scripted.maker
            ? {
                manufacturer: scripted.maker,
                manufacturer_evidence: { confidence: 'medium', sources: [source] },
              }
            : {}),
          ...(scripted.alias
            ? {
                aliases: [
                  {
                    value: scripted.alias,
                    kind: 'house_number',
                    sources: [source],
                    confidence: 'medium',
                  },
                ],
              }
            : {}),
        }
      : {
          summary: 'The synthetic session found no part number in the note.',
          resolution: 'unresolved',
          tried: ['Read the delivered note.'],
        }
    const amended = await call('propose', {
      proposal: { schema_version: 'research-identity/1', ...base, ...resolved },
    })
    if (!amended.ok) {
      throw new SyntheticRefusal('synthetic_research_refused', amended.error)
    }
    return
  }
  // Gaps mode takes fewer fields than an earlier output may have.
  if (mode === 'full' && (await keptListed(items, 'research/1', call, KEPT_RESEARCH_PATCH))) {
    return
  }
  const values =
    mode === 'full'
      ? {
          category: {
            choice: 'proposed_new',
            name: firstCodePoints(note.text, 64).trim() || 'Uncategorised',
            reason: 'No observed category matches the note.',
            sources: [source],
            confidence: 'medium',
          },
          description: {
            text: firstCodePoints(note.text, 2048).trim() || 'Synthetic item',
            sources: [source],
            confidence: 'medium',
          },
        }
      : {}
  const tags = mode === 'full' ? await suggestedTags(manifest, source, call) : {}

  const publish = (ref: string | undefined, suggested: object) =>
    call('propose', {
      proposal: {
        schema_version: 'research/1',
        ...base,
        relies_on: ref
          ? {
              ...relies_on,
              fields: ['identity', 'quantity'],
              values: [{ lot_id: lot.subject_id, field: 'quantity', ref }],
            }
          : relies_on,
        summary: 'Synthetic research from the delivered note.',
        ...values,
        ...suggested,
        notes: [{ record: 'part', text: 'Synthetic research from the delivered note.' }],
      },
    })

  let ref = brief?.quantityRef
  let suggested: object = tags
  let published = await publish(ref, suggested)
  // Since both were read, the quantity may have changed and Auto tags been turned off, in either
  // order. Each is put right once: the quantity read again, or the tags left out.
  const retries = new Set([
    ...(ref ? ['stale'] : []),
    ...('tags' in tags ? ['validation_failed'] : []),
  ])
  while (published.error && retries.delete(published.error)) {
    if (published.error === 'stale') {
      ref = (await syntheticBriefRead(manifest, call))?.quantityRef
    } else {
      suggested = {}
    }
    published = await publish(ref, suggested)
  }
  // A refused output fails the turn rather than ending it as if Research had published.
  if (!published.ok) {
    throw new SyntheticRefusal('synthetic_research_refused', published.error)
  }
}

/**
 * An Images session's output: one a decision item lists, kept whole; otherwise the lot's first photo fetched, its first page previewed as a
 * whole-page stock image with no adjustments, and proposed through `propose_images`. A lot with no
 * delivered photo, or a worker without image tools, publishes nothing; a refused preview fails the turn.
 */
async function publishImages(
  manifest: SessionDriverContext['manifest'],
  items: NonNullable<SyntheticResult['items']>,
  call: Call,
  brief: BriefRead | undefined,
) {
  const lot = manifest as LotInput
  const photo = decodeMediaInputs(
    Buffer.from(manifest.media.manifest, 'utf8'),
    Buffer.from(manifest.media.sha256, 'hex'),
  ).versions.find((version) => version.kind === 'original')
  if (!photo) {
    return
  }
  const fetched = await call('fetch_evidence', {
    evidence_id: photo.evidenceId,
    version_id: photo.versionId,
  })
  const page = fetched.pages?.[0]
  if (!fetched.ok || !fetched.delivered || !fetched.source || !page) {
    return
  }
  // A kept output's citations must have been delivered to this session, as a new one's must.
  if (await keptListed(items, 'images/1', call)) {
    return
  }
  const recipe = {
    version: 'bench-intake-view/2',
    source_version_id: photo.versionId,
    source_digest: photo.digest,
    page: page.page,
    page_width: page.width,
    page_height: page.height,
    view: {
      region: { x: 0, y: 0, width: page.width, height: page.height },
      quarter_turns: 0,
      straighten_millidegrees: 0,
    },
    light: {
      white_balance: false,
      contrast_clip_permille: null,
      gamma_thousandths: null,
      sharpen: false,
    },
  }
  const previewed = await call('preview_images', { crops: [{ label: 'stock', recipe }] })
  // A worker without image tools publishes nothing; any other refused preview fails the turn
  // rather than ending it as if Images had nothing to propose.
  if (previewed.error === 'tool_unavailable') {
    return
  }
  if (!previewed.ok || previewed.crops?.[0]?.state !== 'rendered') {
    throw new SyntheticRefusal('synthetic_images_preview_refused', previewed.error)
  }
  const published = await call('propose_images', {
    proposal: {
      schema_version: 'images/1',
      subject_id: lot.subject_id,
      summary: 'Synthetic images: the whole first photo as a stock image.',
      sources: [fetched.source],
      relies_on: {
        fields: ['identity'],
        sources: [
          fetched.source,
          ...(brief?.identity ?? lot.pinned_proposal_ids).map((id) => ({
            kind: 'proposal',
            proposal_id: id,
          })),
          ...items.map((item) => ({ kind: 'inbox_item', inbox_item_id: item.id })),
        ],
      },
      images: [{ role: 'stock_image', recipe }],
    },
  })
  if (!published.ok) {
    throw new SyntheticRefusal('synthetic_images_refused', published.error)
  }
}

/** A preview or publication the tools refused, with the tool's error code. */
class SyntheticRefusal extends IntakeError {
  readonly code: string

  constructor(
    message: string,
    readonly toolError: string | undefined,
  ) {
    super(message)
    this.code = message
  }
}

/** The text's first `count` code points, so no surrogate pair is split as a UTF-16 cut would. */
function firstCodePoints(text: string, count: number) {
  return [...text].slice(0, count).join('')
}

export async function syntheticTurn(
  turn: Pick<SessionTurn, 'resume'>,
  context: Pick<SessionDriverContext, 'manifest' | 'cwd' | 'lots'>,
  call: (name: string, args: Record<string, unknown>) => Promise<SyntheticResult>,
) {
  if (context.manifest.stage === 'examine') {
    await call('status', {
      text: turn.resume ? 'Examining new evidence' : 'Finding items in the photos',
    })
    const read = await call('read_inbox', { after_seq: '0' })
    const items = read.items ?? []
    await syntheticLeadTurn(
      call as unknown as Parameters<typeof syntheticLeadTurn>[0],
      context.manifest,
      context.cwd,
      items,
    )
    for (const item of items.filter((entry) => entry.kind === 'chat')) {
      await call('reply', { inbox_item_id: item.id, text: 'Synthetic reply: noted.' })
    }
    const last = items.at(-1)
    if (last) {
      await call('read_inbox', { after_seq: last.seq })
    }
    return
  }

  if (context.lots) {
    await syntheticGroupTurn(turn, context.lots, call)
    return
  }
  await syntheticLotTurn(turn, context.manifest, call)
}

/**
 * A lot group's turn: each lot's brief read, one inbox read for the group, then each lot's work
 * as a one-lot session would do it, with only its own items and the group's; then every item
 * acknowledged with the read's token.
 */
async function syntheticGroupTurn(
  turn: Pick<SessionTurn, 'resume'>,
  lots: NonNullable<SessionDriverContext['lots']>,
  call: Call,
) {
  const briefs = new Map<string, BriefRead>()
  for (const lot of lots) {
    const read = await syntheticBriefRead(lot.manifest, call)
    briefs.set(lot.lotId, read ?? { text: 'Could not read the brief' })
  }
  const [first] = [...briefs.values()].map((brief) => brief.text)
  await call('status', {
    text: turn.resume
      ? 'Reading new inbox items'
      : briefs.size === 1
        ? first
        : `${briefs.size} lots: ${first}`,
  })
  // Every page the group has pending, each read acknowledging the one before, all handled below.
  const items: NonNullable<SyntheticResult['items']> = []
  let read = await call('read_inbox', { after_seq: '0' })
  items.push(...(read.items ?? []))
  while ((read.items?.length ?? 0) >= 20 && read.read_token) {
    read = await call('read_inbox', { after_seq: '0', read_token: read.read_token })
    items.push(...(read.items ?? []))
  }
  let token = read.read_token
  // A `match` item's mode applies once acknowledged, so the session reads past it first.
  const modes = new Map<string, string>()
  for (const lot of lots) {
    const delivered = deliveredMode(items.filter((item) => item.lot_id === lot.lotId))
    if (delivered) {
      modes.set(lot.lotId, delivered.mode)
    }
  }
  if (modes.size && token) {
    const again = await call('read_inbox', { after_seq: '0', read_token: token })
    items.push(...(again.items ?? []))
    token = again.read_token
  }
  const stopped = withoutWork(items)
  for (const lot of lots.filter((member) => !stopped.has(member.lotId))) {
    // A lot relies only on its own items; the group's (a lot leaving, a hold) are no lot's.
    const own = items.filter((item) => item.lot_id === lot.lotId)
    // A lot Match holds refuses its publication as stale; the session goes on with its other
    // lots. Any other failure fails the turn, so the group's failure requeues its lots.
    try {
      const callForLot: Call = (name, args) =>
        name === 'fetch_evidence' || name === 'preview_images'
          ? call(name, { ...args, lot_id: lot.lotId })
          : call(name, args)

      await lotWork(turn, lot.manifest, own, callForLot, {
        delivered: modes.get(lot.lotId),
        brief: briefs.get(lot.lotId),
      })
    } catch (error) {
      if (error instanceof SyntheticRefusal) {
        if (error.toolError === 'stale') {
          continue
        }
        // A lot may leave after read_inbox. Only an independently confirmed departure
        // excuses refused work; invalid content or a revoked session still fails.
        if (error.toolError === 'validation_failed' || error.toolError === 'capability_refused') {
          const scope = await call('read_lot', { lot_id: lot.lotId })
          if (!scope.ok && scope.error === 'tool_not_allowed') {
            continue
          }
        }
      }
      throw error
    }
  }
  for (const item of items.filter((entry) => entry.kind === 'chat')) {
    await call('reply', { inbox_item_id: item.id, text: 'Synthetic reply: noted.' })
  }
  if (items.length && token) {
    await call('read_inbox', { after_seq: '0', read_token: token })
  }
}

/** One lot's publication and first-turn question, as a one-lot session does them. */
async function lotWork(
  turn: Pick<SessionTurn, 'resume'>,
  manifest: SessionDriverContext['manifest'],
  items: NonNullable<SyntheticResult['items']>,
  call: Call,
  given: { delivered?: string; brief?: BriefRead },
) {
  await publishOutput(manifest, items, call, given)
  await closeListedQuestion(items, call)
  await askFirstQuestion(turn, manifest, items, call)
}

async function publishOutput(
  manifest: SessionDriverContext['manifest'],
  items: NonNullable<SyntheticResult['items']>,
  call: Call,
  given: { delivered?: string; brief?: BriefRead },
) {
  const note = evidenceNotes(manifest.notes, manifest.batch_id)[0]
  if (manifest.stage === 'images') {
    await publishImages(manifest, items, call, given.brief)
  } else if (note) {
    await publishStageOutput(manifest, note, items, call, given)
  }
}

async function askFirstQuestion(
  turn: Pick<SessionTurn, 'resume'>,
  manifest: SessionDriverContext['manifest'],
  items: NonNullable<SyntheticResult['items']>,
  call: Call,
) {
  const answered = items.some((item) => item.kind === 'answer')
  if (!answered && !turn.resume && manifest.subject_id) {
    const figures = await syntheticFigures(manifest, call)
    await call('ask', {
      ...syntheticQuestion(manifest.subject_id),
      ...(figures ? { figures } : {}),
    })
  }
}

async function syntheticLotTurn(
  turn: Pick<SessionTurn, 'resume'>,
  manifest: SessionDriverContext['manifest'],
  call: Call,
) {
  const brief = await syntheticBriefRead(manifest, call)
  await call('status', {
    text: brief?.text ?? (turn.resume ? 'Reading new inbox items' : 'Reading the evidence'),
  })
  const read = await call('read_inbox', { after_seq: '0' })
  const items = read.items ?? []
  // A `match` item's mode applies once acknowledged, so the session reads past it first.
  const delivered = deliveredMode(items)
  if (delivered) {
    await call('read_inbox', { after_seq: delivered.seq })
  }
  await publishOutput(manifest, items, call, { delivered: delivered?.mode, brief })
  await closeListedQuestion(items, call)
  for (const item of items.filter((entry) => entry.kind === 'chat')) {
    await call('reply', { inbox_item_id: item.id, text: 'Synthetic reply: noted.' })
  }
  await askFirstQuestion(turn, manifest, items, call)
  const last = items.at(-1)
  if (last) {
    await call('read_inbox', { after_seq: last.seq })
  }
}
