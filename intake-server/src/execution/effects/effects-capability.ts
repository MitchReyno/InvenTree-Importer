import { canonical } from '@invimport/contracts/json'
import { sha256 } from '#/db/authority.ts'

/**
 * `bench-effects-plan/5` on the owned fake, for InvenTree 1.7:
 *
 * - the batch's catalogue drafts, new Parts, locations and supplier companies, each before what uses it;
 * - a Part image on a created or image-less existing Part, and gaps fills on an existing Part;
 * - changes to an existing Part: a populated parameter replaced while it still holds the reviewed
 *   value, and a manufacturer or supplier part of a company it has none of;
 * - stock attributed by scan, create, link and read-back, created with the line's details, its tags
 *   set after the barcode link and read back, its notes added as a record of their own, and up to
 *   eight attachments a line;
 * - a datasheet on the Part this plan creates and on the lot's manufacturer part, when it has none;
 * - a provenance file on each record the round wrote to, once it has settled.
 *
 * Each existing-Part write re-reads the field and refuses it as a conflict when it no longer holds
 * what was reviewed; InvenTree has no conditional update, so a write between that read and the
 * request can still be overwritten.
 */
export const EFFECTS_MANIFEST = Object.freeze({
  version: 'bench-effects-capability/5',
  build: 'bench-effects/5',
  capability: 'owned-fake-effects/5',
  qualification: 'owned_fake_only',
  sourceVersion: 'InvenTree/1.7.8',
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
  categoryTemplateCompanyCreation: true,
  arbitraryOverwrite: false,
  createLocation: true,
  recursiveLocationCreation: false,
  createSupplierCompany: true,
  companyImageOnCreate: true,
  partImage: 'created_or_image_less_existing_part',
  datasheetFill: 'part_attachment_commented_datasheet',
  parameterFill: 'create_missing_or_fill_empty',
  existingPartWrites: 'reread_then_write_unconditional',
  stockAttachmentsPerStock: '8',
  stockAttribution: 'own_key_scan_create_link_read_back',
  stockAttachmentEndpoint: 'api_attachment_stockitem',
  parameterModelType: 'part',
  replyDecoding: 'inventree_1_7_8',
  uploadLimitBytes: '10485760',
  stockDetails: 'batch_packaging_status_price_on_create',
  stockNotes: 'html_note_after_link',
  stockTags: 'read_set_after_link_read_back',
  catalogueEffectsPerPlan: '300',
  catalogueCreation: 'category_template_link_manufacturer_from_batch_drafts',
  existingPartChange: 'parameter_expected_value_or_absent_company_part',
  manufacturerPartDatasheet: 'attachment_commented_datasheet_when_none',
  provenanceFiles: 'json_attachment_per_written_record_after_the_round',
})

/** The same scope on a designated InvenTree server; only who may hold it differs. */
export const DESIGNATED_EFFECTS_MANIFEST = Object.freeze({
  ...EFFECTS_MANIFEST,
  capability: 'inventree-effects/2',
  qualification: 'designated_server',
})

export type WritableProfileKind = 'owned-disposable' | 'designated-inventree'

/**
 * The only profile kind that may hold each capability. Kept beside the manifests rather than in
 * them, because each manifest's digest is sealed into retained approvals.
 */
export const CAPABILITY_HOLDERS = Object.freeze({
  'owned-fake-effects/5': 'owned-disposable',
  'inventree-effects/2': 'designated-inventree',
} satisfies Record<string, WritableProfileKind>)

export type EffectsCapability = keyof typeof CAPABILITY_HOLDERS

export function effectsCapable(capability: string | undefined): capability is EffectsCapability {
  return typeof capability === 'string' && Object.hasOwn(CAPABILITY_HOLDERS, capability)
}

export function capabilityHeldBy(capability: string | undefined, profileKind: string) {
  return effectsCapable(capability) && CAPABILITY_HOLDERS[capability] === profileKind
}

/**
 * Whether the deployment can create a drafted parameter template. InvenTree 1.7 takes one only from
 * a staff user (`template_create_by_writer_not_staff.json`), which a designated server's writer is not.
 */
export function templateCreationAdmitted(capability: EffectsCapability) {
  return !capabilityHeldBy(capability, 'designated-inventree')
}

/** The manifest each capability's plans seal. */
const MANIFESTS = {
  'owned-fake-effects/5': EFFECTS_MANIFEST,
  'inventree-effects/2': DESIGNATED_EFFECTS_MANIFEST,
} as const satisfies Record<EffectsCapability, object>

export function effectsManifestDigestFor(capability: EffectsCapability) {
  return sha256(canonical(MANIFESTS[capability])).toString('hex')
}
