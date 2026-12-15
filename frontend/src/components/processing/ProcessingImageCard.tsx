import { useState } from 'react'
import styled from 'styled-components'

import type { MediaEvidenceDto } from '@invimport/contracts'

import { EvidenceViewer } from '#/components/operator/EvidenceViewer'
import { Dialog, Heading, Link, Panel, PhotoStage, Small } from '#/components/ui'
import type { MediaIdentityLabels } from '#/media/identity-labels'
import { previewImage, shownVersion } from '#/media/images'
import { mediaResource } from '#/media/types'
import { color, radius, size, space, typeVar } from '#/theme/generated/tokens'

/** The card's picture box; every card shares it, so the gallery stays even. */
const CARD_STAGE = { width: 4, height: 3 }

type Props = {
  batchId: string
  source: MediaEvidenceDto
  labels?: MediaIdentityLabels
  unavailable: boolean
}

/** One retained file in Processing › Images: its shown version on a 4:3 stage, opening the viewer. */
export function ProcessingImageCard({ batchId, source, labels, unavailable }: Props) {
  const [open, setOpen] = useState(false)
  const name = labels?.evidence.get(source.id) ?? source.label
  const shown = shownVersion(source)
  const page = shown?.state === 'ready' ? shown.pages[0] : undefined
  const image = page ? previewImage(batchId, page, 'card') : undefined
  const state = shown ? shown.state : 'No versions'
  return (
    <Panel>
      <Heading>{name}</Heading>
      <Small>
        {source.versions.length} retained versions · {source.linked_subject_ids.length} linked
        subjects
      </Small>
      <Open
        type="button"
        // The name keeps the state the placeholder shows.
        aria-label={image ? `Open ${name}` : `Open ${name} · ${state}`}
        onClick={() => setOpen(true)}
      >
        {image ? (
          <PhotoStage
            image={image}
            alt=""
            fit="contain"
            fallback={
              <Placeholder>
                <span aria-hidden="true">▧</span>
                {name}
              </Placeholder>
            }
          />
        ) : (
          <Placeholder>
            <span aria-hidden="true">▧</span>
            <span>{name}</span>
            <span>{state}</span>
          </Placeholder>
        )}
      </Open>
      <Versions aria-label={`Versions of ${name}`}>
        {source.versions.map((version) => (
          <div key={version.id}>
            <strong>{version.kind === 'original' ? 'Original' : 'Documentary crop'}</strong>
            <Small>
              {version.state} · {version.pages.length} pages
            </Small>
            {version.state === 'ready' && version.pages[0] && (
              <Link
                href={mediaResource(batchId, 'previews', version.pages[0].preview_id)}
                target="_blank"
                rel="noreferrer"
              >
                Open exact {version.kind === 'original' ? 'original' : 'crop'} preview
              </Link>
            )}
          </div>
        ))}
      </Versions>
      {open && (
        <Dialog title={name} onClose={() => setOpen(false)}>
          <EvidenceViewer
            batchId={batchId}
            evidence={[source]}
            labels={labels}
            unavailable={unavailable}
            initialVersionId={shown?.id}
          />
        </Dialog>
      )}
    </Panel>
  )
}

const Open = styled.button`
  display: block;
  width: 100%;
  aspect-ratio: ${CARD_STAGE.width} / ${CARD_STAGE.height};
  margin-top: ${space[5]};
  padding: 0;
  overflow: hidden;
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.photoStage};
  cursor: zoom-in;
`
const Placeholder = styled.span`
  display: grid;
  place-content: center;
  justify-items: center;
  gap: ${space[3]};
  height: 100%;
  color: ${color.photoFg};
  font-size: ${typeVar.small.size};
`
const Versions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[6]};
  margin-top: ${space[6]};
  padding-top: ${space[6]};
  border-top: 1px solid ${color.line};
  a {
    display: inline-flex;
    align-items: center;
    min-height: ${size.touch};
    color: ${color.accent};
  }
`
