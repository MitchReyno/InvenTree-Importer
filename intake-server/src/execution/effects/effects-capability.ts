import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/db/authority.ts'

/** An explicit fake profile is not a compatibility claim for an InvenTree deployment. */
export const SUPPORTED_EFFECTS_MANIFEST = Object.freeze({
  version: 'bench-effects-capability/1',
  build: 'bench-effects/1',
  capability: 'owned-fake-effects/1',
  qualification: 'owned_fake_only',
  sourceVersion: 'InvenTree/1.5.0',
  createPart: true,
  mappedCategory: true,
  mappedParameters: true,
  manufacturerPart: true,
  supplierPart: true,
  stock: true,
  partAttachment: true,
  stockAttachment: true,
  tags: 'new_part_create_only',
  tagCreation: true,
  primaryImageReplacement: false,
  categoryTemplateCompanyCreation: false,
  arbitraryOverwrite: false,
})

/** Adds supervised creation of new locations and supplier companies; `/1` stays byte-for-byte. */
export const RECORD_EFFECTS_MANIFEST = Object.freeze({
  ...SUPPORTED_EFFECTS_MANIFEST,
  version: 'bench-effects-capability/2',
  build: 'bench-effects/2',
  capability: 'owned-fake-effects/2',
  createLocation: true,
  recursiveLocationCreation: false,
  createSupplierCompany: true,
  companyImageOnCreate: true,
})

/**
 * Adds a Part image on a created or image-less existing Part and gaps fills (a "Datasheet" Part
 * attachment, or a key parameter created or filled) on an existing Part, and up to eight stock
 * attachments per stock line. Each existing-Part write re-reads the field and refuses it as a
 * conflict when it is no longer empty; InvenTree has no conditional update, so a write between
 * that read and the request can still be overwritten. `/1` and `/2` stay byte-for-byte.
 */
export const STAGE_EFFECTS_MANIFEST = Object.freeze({
  ...RECORD_EFFECTS_MANIFEST,
  version: 'bench-effects-capability/3',
  build: 'bench-effects/3',
  capability: 'owned-fake-effects/3',
  partImage: 'created_or_image_less_existing_part',
  datasheetFill: 'part_attachment_commented_datasheet',
  parameterFill: 'create_missing_or_fill_empty',
  existingPartWrites: 'reread_then_write_unconditional',
  stockAttachmentsPerStock: '8',
})

/**
 * `bench-effects-plan/4` on the owned fake answering as InvenTree 1.5.0: every `/3` effect, stock
 * attributed by scan, create, link and read-back, stock attachments through `/api/attachment/`,
 * creates decoded from 1.5.0's real replies, and no file over the server's 10 MiB upload limit.
 */
export const FOURTH_EFFECTS_MANIFEST = Object.freeze({
  ...STAGE_EFFECTS_MANIFEST,
  version: 'bench-effects-capability/4',
  build: 'bench-effects/4',
  capability: 'owned-fake-effects/4',
  stockAttribution: 'own_key_scan_create_link_read_back',
  stockAttachmentEndpoint: 'api_attachment_stockitem',
  parameterModelType: 'part',
  replyDecoding: 'inventree_1_5_0',
  uploadLimitBytes: '10485760',
})

/** The same `/4` scope on a designated InvenTree server; only who may hold it differs. */
export const DESIGNATED_EFFECTS_MANIFEST = Object.freeze({
  ...FOURTH_EFFECTS_MANIFEST,
  capability: 'inventree-effects/1',
  qualification: 'designated_server',
})

/**
 * `bench-effects-plan/5` on the owned fake, for InvenTree 1.7: every `/4` effect, a stock create
 * that carries the line's details, its tags set after the barcode link and confirmed by reading
 * them back, its notes added as a record of their own, the
 * batch's catalogue drafts created before the Parts that use them, and changes to an existing Part:
 * a populated parameter replaced while it still holds the reviewed value, and a manufacturer or
 * supplier part of a company it has none of. A datasheet goes on the Part this plan creates and on
 * the lot's manufacturer part, when that has none. A provenance file goes on each record the round
 * wrote to, once it has settled.
 */
export const FIFTH_EFFECTS_MANIFEST = Object.freeze({
  ...FOURTH_EFFECTS_MANIFEST,
  version: 'bench-effects-capability/5',
  build: 'bench-effects/5',
  capability: 'owned-fake-effects/5',
  sourceVersion: 'InvenTree/1.7.8',
  replyDecoding: 'inventree_1_7_8',
  stockDetails: 'batch_packaging_status_price_on_create',
  stockNotes: 'html_note_after_link',
  stockTags: 'read_set_after_link_read_back',
  catalogueEffectsPerPlan: '300',
  categoryTemplateCompanyCreation: true,
  catalogueCreation: 'category_template_link_manufacturer_from_batch_drafts',
  existingPartChange: 'parameter_expected_value_or_absent_company_part',
  manufacturerPartDatasheet: 'attachment_commented_datasheet_when_none',
  provenanceFiles: 'json_attachment_per_written_record_after_the_round',
})

/** The same `/5` scope on a designated InvenTree server. */
export const DESIGNATED_FIFTH_EFFECTS_MANIFEST = Object.freeze({
  ...FIFTH_EFFECTS_MANIFEST,
  capability: 'inventree-effects/2',
  qualification: 'designated_server',
})

/** A send the transport gates by capability. */
export type CapabilityKind =
  | 'create_part'
  | 'parameter'
  | 'manufacturer'
  | 'supplier'
  | 'create_stock'
  | 'part_attachment'
  | 'create_location'
  | 'create_company'
  | 'part_image'
  | 'datasheet_fill'
  | 'parameter_fill'
  | 'stock_attachment'
  | 'link_stock_barcode'
  /** The detail fields of a stock create, beyond Part, quantity and location. */
  | 'stock_details'
  | 'stock_tags'
  | 'stock_note'
  /** Categories, templates, links and manufacturers from a batch's drafts; before the Parts that use them. */
  | 'catalogue_create'
  /**
   * A populated parameter's new value, and a manufacturer or supplier part, on an existing Part.
   */
  | 'existing_part_change'
  /** A datasheet on a manufacturer part, and the comment that says so on a new Part's. */
  | 'manufacturer_datasheet'
  /** A provenance file on a Part, company part, stock item or company the round wrote to. */
  | 'record_file'
  /** A purchase order, its lines, note and files, its actions, and stock that names it. */
  | 'purchase_order'

export type WritableProfileKind = 'owned-disposable' | 'designated-inventree'

interface CapabilityGate {
  /** The only profile kind that may hold the capability. */
  holder: WritableProfileKind
  admits: readonly CapabilityKind[]
}

const BASE_KINDS: readonly CapabilityKind[] = [
  'create_part',
  'parameter',
  'manufacturer',
  'supplier',
  'create_stock',
  'part_attachment',
]
const RECORD_KINDS: readonly CapabilityKind[] = [...BASE_KINDS, 'create_location', 'create_company']
const STAGE_KINDS: readonly CapabilityKind[] = [
  ...RECORD_KINDS,
  'part_image',
  'datasheet_fill',
  'parameter_fill',
]
const FOURTH_KINDS: readonly CapabilityKind[] = [
  ...STAGE_KINDS,
  'stock_attachment',
  'link_stock_barcode',
]
const FIFTH_KINDS: readonly CapabilityKind[] = [
  ...FOURTH_KINDS,
  'stock_details',
  'stock_tags',
  'stock_note',
  'catalogue_create',
  'existing_part_change',
  'manufacturer_datasheet',
  'record_file',
  'purchase_order',
]

/**
 * Who may hold each capability and which sends it admits. Kept beside the manifests rather than in
 * them, because each manifest's digest is sealed into retained approvals.
 */
export const CAPABILITY_GATES = Object.freeze({
  'owned-fake-media/1': { holder: 'owned-disposable', admits: ['stock_attachment'] },
  'owned-fake-effects/1': { holder: 'owned-disposable', admits: BASE_KINDS },
  'owned-fake-effects/2': { holder: 'owned-disposable', admits: RECORD_KINDS },
  'owned-fake-effects/3': { holder: 'owned-disposable', admits: STAGE_KINDS },
  'owned-fake-effects/4': { holder: 'owned-disposable', admits: FOURTH_KINDS },
  'owned-fake-effects/5': { holder: 'owned-disposable', admits: FIFTH_KINDS },
  'inventree-effects/1': {
    holder: 'designated-inventree',
    admits: FOURTH_KINDS,
  },
  'inventree-effects/2': {
    holder: 'designated-inventree',
    admits: FIFTH_KINDS,
  },
} satisfies Record<string, CapabilityGate>)

export type GatedCapability = keyof typeof CAPABILITY_GATES

function gate(capability: string | undefined): CapabilityGate | undefined {
  if (typeof capability !== 'string' || !Object.hasOwn(CAPABILITY_GATES, capability)) {
    return undefined
  }
  return CAPABILITY_GATES[capability as GatedCapability]
}

export function capabilityAdmits(capability: string | undefined, kind: CapabilityKind) {
  return gate(capability)?.admits.includes(kind) ?? false
}

export function capabilityHeldBy(capability: string | undefined, profileKind: string) {
  return gate(capability)?.holder === profileKind
}

/** Part images and gaps fills, with the runner behaviour that came with them in `/3`. */
export function stageEffectsAdmitted(capability: string | undefined) {
  return (['part_image', 'datasheet_fill', 'parameter_fill'] as const).every((kind) =>
    capabilityAdmits(capability, kind),
  )
}

/** Whether stock is added with its details, notes and tags. */
export function stockDetailsAdmitted(capability: string | undefined) {
  return (['stock_details', 'stock_note', 'stock_tags'] as const).every((kind) =>
    capabilityAdmits(capability, kind),
  )
}

/** Whether the deployment can create a batch's catalogue drafts, which the fifth version adds. */
export function catalogueCreationAdmitted(capability: string | undefined) {
  return capabilityAdmits(capability, 'catalogue_create')
}

/**
 * Whether the deployment can create a drafted parameter template. InvenTree 1.7 takes one only from
 * a staff user (`template_create_by_writer_not_staff.json`), which a designated server's writer is not.
 */
export function templateCreationAdmitted(capability: string | undefined) {
  return (
    catalogueCreationAdmitted(capability) && !capabilityHeldBy(capability, 'designated-inventree')
  )
}

/**
 * Whether the deployment can change what an existing Part already has, which the fifth version
 * adds.
 */
export function existingPartChangesAdmitted(capability: string | undefined) {
  return capabilityAdmits(capability, 'existing_part_change')
}

/** Whether datasheets go where the importer puts them, which the fifth version adds. */
export function datasheetPlacementAdmitted(capability: string | undefined) {
  return capabilityAdmits(capability, 'manufacturer_datasheet')
}

/** `/1`–`/3` have one capability per plan version; later ones a manifest per capability. */
const MANIFESTS = {
  'bench-effects-plan/1': SUPPORTED_EFFECTS_MANIFEST,
  'bench-effects-plan/2': RECORD_EFFECTS_MANIFEST,
  'bench-effects-plan/3': STAGE_EFFECTS_MANIFEST,
  'owned-fake-effects/4': FOURTH_EFFECTS_MANIFEST,
  'inventree-effects/1': DESIGNATED_EFFECTS_MANIFEST,
  'owned-fake-effects/5': FIFTH_EFFECTS_MANIFEST,
  'inventree-effects/2': DESIGNATED_FIFTH_EFFECTS_MANIFEST,
} as const

export type ManifestKey = keyof typeof MANIFESTS

export function effectsManifestDigestFor(key: ManifestKey) {
  return sha256(canonical(MANIFESTS[key])).toString('hex')
}
