import {
  validate,
  type ProcessingImageCropDto,
  type ProcessingImagesProposalDto,
} from '@invimport/contracts'
import { viewSizes } from '@invimport/contracts/media'
import { mediaId } from './media-evidence'

type View = Partial<ProcessingImageCropDto['recipe']['view']>
type Light = Partial<ProcessingImageCropDto['recipe']['light']>

/** A rendered crop of photo `Bench bag`, unadjusted unless given a view or light. */
export function imageCrop(
  index: number,
  extra: Partial<Omit<ProcessingImageCropDto, 'recipe'>> = {},
  view: View = {},
  light: Light = {},
): ProcessingImageCropDto {
  const crop: ProcessingImageCropDto = {
    index,
    role: 'stock_image',
    recipe: {
      version: 'bench-intake-view/2',
      source_version_id: mediaId(0x102),
      source_digest: 'a'.repeat(64),
      page: 1,
      page_width: 4000,
      page_height: 3000,
      view: {
        region: { x: 10, y: 20, width: 1400, height: 700 },
        quarter_turns: 0,
        straighten_millidegrees: 0,
        ...view,
      },
      light: {
        white_balance: false,
        contrast_clip_permille: null,
        gamma_thousandths: null,
        sharpen: false,
        ...light,
      },
    },
    sizes: viewSizes({
      page_width: 4000,
      page_height: 3000,
      view: {
        region: { x: 10, y: 20, width: 1400, height: 700 },
        quarter_turns: 0,
        straighten_millidegrees: 0,
        ...view,
      },
    }),
    flags: [],
    state: 'ready',
    evidence_id: mediaId(2),
    evidence_label: 'Bench bag',
    document: false,
    ...extra,
  }
  imagesProposal([crop])

  return crop
}

/** A lot's Images proposal holding `crops`. */
export function imagesProposal(crops: ProcessingImageCropDto[]): ProcessingImagesProposalDto {
  const proposal: ProcessingImagesProposalDto = {
    proposal_id: mediaId(20),
    job_id: mediaId(21),
    attempt_id: mediaId(23),
    lot_id: mediaId(22),
    summary: 'Two crops of the part.',
    created_at: '2026-11-06T01:00:00.000Z',
    stale: false,
    crops,
  }
  validate('ProcessingImagesReview', {
    media_revision: '1',
    proposals: [proposal],
    selections: [],
  })

  return proposal
}
