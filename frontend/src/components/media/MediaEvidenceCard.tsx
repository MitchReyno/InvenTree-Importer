import styled from 'styled-components'

import type { MediaEvidenceDto, MediaVersionDto } from '@invimport/contracts'

import { Button, DebugDetails, Link, PhotoStage, Small, Subheading } from '#/components/ui'
import type { MediaIdentityLabels } from '#/media/identity-labels'
import { previewImage } from '#/media/images'
import { mediaResource } from '#/media/types'
import { color, radius, space, typeVar } from '#/theme/generated/tokens'

/** The file viewer's page stage: one height for every page, so the dialog never jumps. */
const PREVIEW_HEIGHT = 280

interface Props {
  labels: MediaIdentityLabels
  batchId: string
  evidence: MediaEvidenceDto
  disabled: boolean
  onCrop: (version: MediaVersionDto, page: number) => void
}

export function MediaEvidenceCard({ batchId, evidence, disabled, onCrop, labels }: Props) {
  return (
    <Card>
      <Subheading>{labels.evidence.get(evidence.id)}</Subheading>
      {evidence.versions.map((version) => (
        <Version key={version.id}>
          <Small>
            {labels.versions.get(version.id)} · {version.state.replaceAll('_', ' ')}
          </Small>
          {version.pages.map((page) => (
            <figure key={page.page}>
              <Preview>
                <PhotoStage
                  // Fitted within the stage's height, so a page shows no wider than this.
                  image={previewImage(
                    batchId,
                    page,
                    'card',
                    `min(100vw, ${Math.ceil((PREVIEW_HEIGHT * page.width) / page.height)}px)`,
                  )}
                  alt={`${evidence.label}, ${version.kind}, page ${page.page}`}
                  fit="contain"
                  fallback={
                    <Missing>
                      <span aria-hidden="true">▧</span>
                      {evidence.label}
                    </Missing>
                  }
                />
              </Preview>
              <figcaption>
                {page.width} × {page.height} source pixels · page {page.page}
              </figcaption>
              {version.kind === 'original' && (
                <Button disabled={disabled} onClick={() => onCrop(version, page.page)}>
                  Prepare crop / rotation
                </Button>
              )}
            </figure>
          ))}
          <Link href={mediaResource(batchId, 'versions', version.id)} download>
            Download retained {version.kind}
          </Link>
          <DebugDetails
            label="Retained byte identity"
            rows={[
              { label: 'Bytes', value: version.byte_size },
              { label: 'SHA-256', value: version.digest },
              ...(version.decoder_build
                ? [{ label: 'Decoder build', value: version.decoder_build }]
                : []),
            ]}
          />
        </Version>
      ))}
    </Card>
  )
}

const Card = styled.article`
  display: grid;
  gap: ${space[5]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  padding: ${space[6]};
  margin: ${space[6]} 0;
`

const Version = styled.div`
  display: grid;
  gap: ${space[4]};
  overflow-wrap: anywhere;

  figure {
    display: grid;
    gap: ${space[4]};
    margin: 0;
  }

  figcaption {
    font-size: ${typeVar.small.size};
    color: ${color.muted};
  }
`

const Preview = styled.div`
  height: ${PREVIEW_HEIGHT}px;
  overflow: hidden;
  border-radius: ${radius.thumb};
  background: ${color.photoStage};
`
const Missing = styled.span`
  display: grid;
  place-content: center;
  justify-items: center;
  gap: ${space[3]};
  color: ${color.photoFg};
  font-size: ${typeVar.small.size};
`
