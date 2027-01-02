import { useState } from 'react'
import styled from 'styled-components'
import type { MediaEvidenceDto, SessionHistoryLinkDto } from '@invimport/contracts'
import { Link, Small } from '#/components/ui'
import { thumbnailUrl } from '#/media/images'
import { linkTarget, type HistoryContext } from '#/components/processing/history/HistoryLink'
import { color, radius, space, typeVar } from '#/theme/generated/tokens'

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
  return first?.page === link.page ? first.preview_id : undefined
}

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
  const [failed, setFailed] = useState(false)
  const previewId = photoPreview(link, evidence)
  const pictured = previewId !== undefined && !failed

  // One link either way, so a picture arriving doesn't take the focus from it.
  return (
    <Item data-pictured={pictured || undefined}>
      <Link href={linkTarget(link, context).href} title={link.label}>
        {pictured ? (
          <img
            src={thumbnailUrl(context.batchId, previewId)}
            alt={link.label}
            loading="lazy"
            decoding="async"
            onError={() => setFailed(true)}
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
