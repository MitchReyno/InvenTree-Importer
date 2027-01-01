import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/digest.ts'
import {
  RECORD_EFFECTS_BUILD,
  RECORD_EFFECTS_CAPABILITY,
  companyCreateKey,
  decodeEffectsPlan,
  effectsPlanManifestDigest,
  locationCreateKey,
  logicalEffectKey,
  recordSpecDigest,
  type EffectsPlan,
  type PartBinding,
  type RecordPrior,
} from '#/execution/effects/effects-plan.ts'
import type { StockLineDetails } from '#/execution/effects/stock-line-details.ts'
import {
  linkEffectKey,
  stockAttachmentKey,
  noteEffectKey,
  tagsEffectKey,
} from '#/execution/effects/stock-steps.ts'
import {
  buildRealServerPlan,
  buildStageEffectsPlan,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import {
  partDestinationKey,
  partTransferKey,
  type PartTransfer,
} from '#/execution/attachments/part-attachment-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { evidence, EXISTING_PART, id, part, SCOPE, SOURCE } from './effects-run-plan.ts'

/** What an earlier run of the source made, for a plan that uses it again. */
export interface EarlierRecords {
  part: RecordPrior
  location: RecordPrior | null
  company: RecordPrior | null
  file: NonNullable<PartTransfer['prior']>
}

export interface NewRecords {
  /**
   * `/3` sends one line's key with its create; `/4` links it after, and attaches its photo; `/5`
   * also gives each line the `details` and `stockTags` it names.
   */
  version?: 3 | 4 | 5
  details?: StockLineDetails
  stockTags?: string[]
  /**
   * What the plan makes: every record; one of each kind of record (`records`), with no file or
   * other line; the same with no parameter (`each`); only the Part with its effects and stock; only
   * a bare Part with its file and stock; or only stock on a Part already in InvenTree. A run
   * re-reads its whole plan at each step, so a smaller one is quicker.
   */
  makes?: 'all' | 'records' | 'each' | 'part' | 'file' | 'stock'
  /** False to attach no photo to the first line's stock. */
  photographed?: boolean
  /** Whether the new company has a logo. */
  logo?: boolean
  tags?: string[]
  /** The new Part's and company's description. */
  description?: string
  /** Whether the new location is at the top level, and the other line is in no location. */
  unplaced?: boolean
  earlier?: EarlierRecords
  /** Moves the stock lines to other keys, as each approval of a source must. */
  lines?: number
}

/**
 * A plan making one of each record: a location, a company, and a Part with a parameter, a
 * manufacturer, a supplier and a file. One stock line goes on that Part in that location, and one on
 * a Part already in InvenTree. With `earlier`, it uses an earlier run's records instead.
 */
export function newRecordsPlan({
  version = 3,
  makes = 'all',
  logo = false,
  tags = [],
  unplaced = false,
  earlier,
  lines = 0,
  photographed = true,
  description,
  details = {},
  stockTags = [],
}: NewRecords = {}) {
  const plain = part(id(401), 'New Part', earlier?.part ?? null)
  const oneLine = makes === 'records' || makes === 'each'
  const bare = {
    ...(makes === 'file' || makes === 'each' ? { parameters: [] } : {}),
    ...(makes === 'file' ? { manufacturer: null, supplier: null } : {}),
  }
  const spec = {
    ...plain.spec,
    ...bare,
    tags,
    ...(description === undefined ? {} : { description }),
  }
  const binding: PartBinding = { ...plain, spec, specDigest: recordSpecDigest(spec as never) }
  const createPart = logicalEffectKey(binding.subjectId, 'create_part')
  const image = evidence(501, 'image/png')
  const transfer: PartTransfer = {
    artifactKey: id(301),
    partSubjectId: binding.subjectId,
    destinationKey: partDestinationKey(binding.subjectId, null, binding),
    part: earlier?.part.pk ?? null,
    partOperationKey: earlier ? null : createPart,
    version: image,
    prior: earlier?.file ?? null,
  }
  const location = { name: 'Shelf C', description: 'Reels', parent: unplaced ? null : '12' }
  const company = {
    name: 'Acme Reels',
    description: description ?? '',
    isManufacturer: true,
    logo: logo ? image : null,
  }
  const line = (n: number, onNewPart: boolean, inNewLocation = false) => ({
    operationKey: id(100 + n + lines),
    contributionKey: id(200 + n + lines),
    part: onNewPart ? (earlier?.part.pk ?? null) : EXISTING_PART,
    partOperationKey: onNewPart && !earlier ? createPart : null,
    location: inNewLocation ? (earlier?.location?.pk ?? null) : unplaced ? null : '43',
    locationOperationKey: inNewLocation && !earlier ? locationCreateKey(id(601)) : null,
    quantity: '2.5',
    barcode: contributionBarcode(SOURCE, id(200 + n + lines)),
    ...(version === 5 ? { details, tags: stockTags } : {}),
  })
  const every = <T>(records: T[]) => (makes === 'all' || oneLine ? records : [])
  const photo = { ...image, artifactKey: id(304 + lines), stockOperationKey: id(101 + lines) }
  const input: StageEffectsPlanInput = {
    ...SCOPE,
    parts: makes === 'stock' ? [] : [binding],
    partAttachments: makes === 'stock' || oneLine ? [] : [transfer],
    locations: every([
      {
        draftId: id(601),
        spec: location,
        specDigest: recordSpecDigest(location),
        prior: earlier?.location ?? null,
      },
    ]),
    companies: every([
      {
        draftId: id(602),
        spec: company,
        specDigest: recordSpecDigest(company),
        prior: earlier?.company ?? null,
      },
    ]),
    operations: [
      line(1, makes !== 'stock', makes === 'all' || oneLine),
      ...(oneLine ? [] : [line(2, false)]),
    ],
    evidence: [image],
    attachments:
      version >= 4 && photographed ? [{ ...photo, destination: 'stock_attachment' }] : [],
    partImages: [],
    gapsFills: [],
  }
  const { plan }: { plan: EffectsPlan } =
    version === 3
      ? buildStageEffectsPlan(input)
      : buildRealServerPlan(input, `owned-fake-effects/${version}`)
  return {
    plan,
    transfer,
    keys: {
      createPart,
      createLocation: locationCreateKey(id(601)),
      createCompany: companyCreateKey(id(602)),
      parameter: logicalEffectKey(binding.subjectId, 'parameter', '11'),
      manufacturer: logicalEffectKey(binding.subjectId, 'manufacturer'),
      supplier: logicalEffectKey(binding.subjectId, 'supplier'),
      file: partTransferKey(transfer),
      newStock: id(101 + lines),
      stock: id(102 + lines),
      newLink: linkEffectKey(id(101 + lines)),
      link: linkEffectKey(id(102 + lines)),
      newTags: tagsEffectKey(id(101 + lines)),
      tags: tagsEffectKey(id(102 + lines)),
      newNote: noteEffectKey(id(101 + lines)),
      note: noteEffectKey(id(102 + lines)),
      photo: stockAttachmentKey(id(304 + lines)),
    },
  }
}

/** The `/3` plan as the build before it wrote it, which a target may still hold runs of. */
export function earlierEffectsPlan(): EffectsPlan {
  const {
    partImages: _images,
    gapsFills: _fills,
    ...fields
  } = newRecordsPlan({ makes: 'part' }).plan
  const version = 'bench-effects-plan/2'
  const bytes = Buffer.from(
    canonical({
      ...fields,
      version,
      manifestDigest: effectsPlanManifestDigest(version, RECORD_EFFECTS_CAPABILITY),
      build: RECORD_EFFECTS_BUILD,
      capability: RECORD_EFFECTS_CAPABILITY,
    }),
  )
  return decodeEffectsPlan(bytes, sha256(bytes))
}
