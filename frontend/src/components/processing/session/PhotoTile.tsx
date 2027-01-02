import { useState } from 'react'
import styled from 'styled-components'
import type { MediaEvidenceDto, SessionHistoryLinkDto } from '@invimport/contracts'
import { thumbnailUrl } from '#/media/images'
import { linkTarget, type HistoryContext } from '#/components/processing/history/HistoryLink'
import { color, radius, ring, space, typeVar } from '#/theme/generated/tokens'

/** The page a photo link names, where Capture's read still has a picture of it. */
export function photoPreview(
  link: SessionHistoryLinkDto,
  evidence: readonly MediaEvidenceDto[] | undefined,
) {
  if (link.kind !== 'capture_evidence') {
    return undefined
  }
  return evidence
    ?.find(({ id }) => id === link.evidence_id)
    ?.versions.find(({ id }) => id === link.version_id)
    ?.pages.find(({ page }) => page === link.page)?.preview_id
}

/** A photo as a small picture that opens it in Capture, named by its file. */
export function PhotoTile({
  link,
  previewId,
  views = 1,
  context,
}: {
  link: Extract<SessionHistoryLinkDto, { kind: 'capture_evidence' }>
  previewId: string
  /** How often the session viewed it, said when more than once. */
  views?: number
  context: HistoryContext
}) {
  const [failed, setFailed] = useState(false)

  return (
    <Tile href={linkTarget(link, context).href} title={link.label}>
      {failed ? (
        <Name>{link.label}</Name>
      ) : (
        <img
          src={thumbnailUrl(context.batchId, previewId)}
          alt={link.label}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      )}
      {views > 1 && <Views>{views} views</Views>}
    </Tile>
  )
}

const Tile = styled.a`
  position: relative;
  display: block;
  aspect-ratio: 4 / 3;
  overflow: hidden;
  border: 1px solid ${color.line};
  border-radius: ${radius.input};
  background: ${color.photoStage};
  color: ${color.photoFg};
  text-decoration: none;
  overflow-wrap: anywhere;
  &:focus-visible {
    outline: ${ring.width} solid ${color.accent};
    outline-offset: ${ring.offset};
  }
  img {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
`

const Name = styled.span`
  display: block;
  padding: ${space[2]};
  font-size: ${typeVar.label.size};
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
`
