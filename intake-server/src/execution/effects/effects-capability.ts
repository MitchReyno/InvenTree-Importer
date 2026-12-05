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

const MANIFESTS = {
  'bench-effects-plan/1': SUPPORTED_EFFECTS_MANIFEST,
  'bench-effects-plan/2': RECORD_EFFECTS_MANIFEST,
  'bench-effects-plan/3': STAGE_EFFECTS_MANIFEST,
} as const

export function effectsManifestDigestFor(version: keyof typeof MANIFESTS) {
  return sha256(canonical(MANIFESTS[version])).toString('hex')
}
