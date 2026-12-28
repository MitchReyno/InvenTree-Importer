import type { ManualIssueDto } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { logicalEffectKey, type PartBinding } from '#/execution/effects/effects-plan.ts'
import {
  wholeDocument,
  type ManufacturerDatasheet,
} from '#/execution/effects/manufacturer-datasheets.ts'
import type { MediaInputVersion } from '#/media/inputs.service.ts'
import { NOTHING_MADE, type MadeByLot } from './earlier-rounds.service.ts'
import { grouped, type LotMaker } from './existing-part-scope.ts'
import { issue } from './issue.ts'
import { evidenceVersion } from './media/media-plan.ts'
import type { ManualMaterial } from './model.ts'

/** A lot's manufacturer part, on an existing Part or one this plan creates. */
export type PlacedMaker = Omit<LotMaker, 'part'> & { part: string | null }

/** The PDF chosen for a Part, and the whole document it is or was cut from. */
interface ChosenDatasheet {
  version: MediaInputVersion
  document: MediaInputVersion
}

/** The manufacturer part each lot's new Part is created with; one made earlier has had its own. */
export function newPartMakers(
  { effects }: Pick<ManualMaterial, 'effects'>,
  parts: readonly PartBinding[],
): PlacedMaker[] {
  return parts.flatMap(({ subjectId, spec, prior }) => {
    if (prior || !spec.manufacturer) {
      return []
    }
    const createKey = logicalEffectKey(subjectId, 'create_part')
    return effects
      .filter((effect) => 'part_operation_key' in effect && effect.part_operation_key === createKey)
      .map(({ lot_id: lotId }) => ({
        lotId,
        partSubjectId: subjectId,
        part: null,
        manufacturerPart: { operationKey: logicalEffectKey(subjectId, 'manufacturer') },
        datasheet: 'absent' as const,
      }))
  })
}

/**
 * The datasheets the lots' manufacturer parts get, one each, with the whole document beside pages
 * cut from it unless InvenTree would refuse its size. One that has a datasheet already gets none,
 * and one that couldn't be read blocks. Nor does one an earlier round of a lot gave this datasheet:
 * if it is gone, someone took it out.
 */
export function manufacturerDatasheetScope(
  makers: readonly PlacedMaker[],
  chosenFor: (partSubjectId: string) => ChosenDatasheet | undefined,
  madeBefore: (lotId: string) => Pick<MadeByLot, 'makerDatasheet'> = () => NOTHING_MADE,
) {
  const issues: ManualIssueDto[] = []
  const versions: MediaInputVersion[] = []
  const manufacturerDatasheets: ManufacturerDatasheet[] = []
  const wanted = makers.flatMap((maker) => {
    const chosen = chosenFor(maker.partSubjectId)
    return chosen ? [{ ...maker, ...chosen }] : []
  })
  for (const group of grouped(wanted, (item) => canonical(item.manufacturerPart))) {
    const given = ({ lotId, manufacturerPart, version }: (typeof group)[number]) =>
      'pk' in manufacturerPart &&
      madeBefore(lotId).makerDatasheet(manufacturerPart.pk, version.digest)

    if (group.some((maker) => maker.datasheet === 'present' || given(maker))) {
      continue
    }
    if (group.some(({ datasheet }) => datasheet === 'unknown')) {
      issues.push(...group.map(({ lotId }) => unread(lotId)))
      continue
    }
    if (new Set(group.map(({ version }) => version.digest)).size > 1) {
      issues.push(...group.map(({ lotId }) => choiceRequired(lotId)))
      continue
    }
    const { partSubjectId, part, manufacturerPart, version, document } = group[0]!
    const both = [version, document]
    const placed = { partSubjectId, part, manufacturerPart }
    versions.push(...new Set(both))
    const datasheet = evidenceVersion(version, both)
    const whole = evidenceVersion(document, both)
    manufacturerDatasheets.push({ ...placed, document: 'datasheet', version: datasheet })
    if (wholeDocument(datasheet, [whole]) === 'beside') {
      manufacturerDatasheets.push({ ...placed, document: 'full_document', version: whole })
    }
  }
  return { manufacturerDatasheets, versions, issues }
}

function unread(lotId: string) {
  return issue(
    'datasheet_unknown',
    'InvenTree couldn’t show whether this lot’s manufacturer part has a datasheet, so none is planned. Prepare again, or clear the PDF selected as the Part’s attachment.',
    lotId,
  )
}

function choiceRequired(lotId: string) {
  return issue(
    'datasheet_choice_required',
    'Lots for the same manufacturer part choose different datasheets. Keep one datasheet for it.',
    lotId,
  )
}
