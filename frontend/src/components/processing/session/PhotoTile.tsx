import styled from 'styled-components'
import type { MediaEvidenceDto, SessionHistoryLinkDto } from '@invimport/contracts'
import { belowCondition, Link, LoadingImage, Small } from '#/components/ui'
import { coverSizes, previewImage } from '#/media/images'
import { useKeyedState } from '#/media/useKeyedState'
import { linkTarget, type HistoryContext } from '#/components/processing/history/HistoryLink'
import { breakpoint, color, radius, space, typeVar } from '#/theme/generated/tokens'

type PhotoLink = Extract<SessionHistoryLinkDto, { kind: 'capture_evidence' }>

/**
 * The picture of the page a photo link opens, where Capture's read still has one. Capture opens a
 * version at its first page, so a link to a later page has none rather than a misleading one.
 */
export function photoPreview(link: PhotoLink, evidence: readonly MediaEvidenceDto[] | undefined) {
  const version = evidence
    ?.find(({ id }) => id === link.evidence_id)
    ?.versions.find(({ id }) => id === link.version_id)
  const first = version?.state === 'ready' ? version.pages[0] : undefined
  return first?.page === link.page ? first : undefined
}

/** About a third of the side panel, which spans the page once the panels stack. */
const TILE = { width: 88, height: 66 }
const STACKED_TILE = { width: 240, height: 180 }

/** A photo that opens in Capture, as a small picture or, where there is none, by its name. */
export function PhotoTile({
  link,
  evidence,
  views = 1,
  context,
}: {
  link: PhotoLink
  evidence: readonly MediaEvidenceDto[] | undefined
  /** How often the session viewed it, said when more than once. */
  views?: number
  context: HistoryContext
}) {
  const page = photoPreview(link, evidence)
  const [failed, setFailed] = useKeyedState(page?.preview_id ?? '', false)
  const pictured = page !== undefined && !failed

  // One link either way, so a picture arriving doesn't take the focus from it.
  return (
    <Item data-pictured={pictured || undefined}>
      <Link href={linkTarget(link, context).href} title={link.label}>
        {pictured ? (
          <LoadingImage
            {...previewImage(
              context.batchId,
              page,
              'thumbnail',
              `${belowCondition(breakpoint.compact)} ${coverSizes(STACKED_TILE, page)}, ${coverSizes(TILE, page)}`,
            )}
            alt={link.label}
            loading="lazy"
            decoding="async"
            onError={() => setFailed(() => true)}
          />
        ) : (
          link.label
        )}
      </Link>
      {views > 1 && (pictured ? <Views>{views} views</Views> : <Small> · {views} views</Small>)}
    </Item>
  )
}

const Item = styled.li`
  position: relative;
  min-width: 0;
  &:not([data-pictured]) {
    grid-column: 1 / -1;
  }
  &[data-pictured] a {
    display: block;
    aspect-ratio: 4 / 3;
    overflow: hidden;
    border: 1px solid ${color.line};
    border-radius: ${radius.input};
    background: ${color.photoStage};
  }
  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
`

const Views = styled.span`
  position: absolute;
  right: ${space[1]};
  bottom: ${space[1]};
  padding: 0 ${space[2]};
  border-radius: ${radius.sm};
  background: ${color.photoScrim};
  color: ${color.photoFg};
  font-size: ${typeVar.label.size};
  pointer-events: none;
`
