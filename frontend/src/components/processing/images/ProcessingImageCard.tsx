import { useState } from 'react'
import styled from 'styled-components'
import type { MediaEvidenceDto } from '@invimport/contracts'
import { color, radius, size, space, typeVar } from '#/theme/generated/tokens'
import { Dialog, Heading, Link, Panel, PhotoStage, Small } from '#/components/ui'
import { EvidenceViewer } from '#/components/operator/EvidenceViewer'
import { mediaResource } from '#/media/types'
import { previewImage, shownVersion } from '#/media/images'
import { extractedPages } from '@invimport/contracts/media'
import { isUnpreviewed, versionKindText, versionStateText } from '#/media/page-extract'
import type { MediaIdentityLabels } from '#/media/identity-labels'

/** The card's picture box; every card shares it, so the gallery stays even. */
const CARD_STAGE = { width: 4, height: 3 }

type Props = {
  batchId: string
  source: MediaEvidenceDto
  labels?: MediaIdentityLabels
  unavailable: boolean
}

const count = (many: number, noun: string) => `${many} ${noun}${many === 1 ? '' : 's'}`

/** One retained file in Processing › Images: its shown version on a 4:3 stage, opening the viewer. */
export function ProcessingImageCard({ batchId, source, labels, unavailable }: Props) {
  const [open, setOpen] = useState(false)
  const name = labels?.evidence.get(source.id) ?? source.label
  const shown = shownVersion(source)
  const page = shown?.state === 'ready' ? shown.pages[0] : undefined
  const image = page ? previewImage(batchId, page, 'card') : undefined
  const state = shown ? versionStateText(shown) : 'No versions'
  return (
    <Panel>
      <Heading>{name}</Heading>
      <Small>
        {count(source.versions.length, 'retained version')} ·{' '}
        {count(source.linked_subject_ids.length, 'linked subject')}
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
            <strong>{versionKindText(version)}</strong>
            <Small>
              {versionStateText(version)}
              {!isUnpreviewed(version) && ` · ${count(version.pages.length, 'page')}`}
            </Small>
            {version.state === 'ready' && version.pages[0] && (
              <Link
                href={mediaResource(batchId, 'previews', version.pages[0].preview_id)}
                target="_blank"
                rel="noreferrer"
              >
                Open exact{' '}
                {version.kind === 'original' ? 'original' : (extractedPages(version) ?? 'crop')}{' '}
                preview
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
