import type { MediaIdentityLabels } from '#/media/identity-labels'
import { useEffect, useRef } from 'react'
import styled from 'styled-components'
import { color, radius, space, typeVar } from '#/theme/generated/tokens'
import type { MediaEvidenceDto, MediaSnapshotDto, MediaVersionDto } from '@invimport/contracts'
import { Button, DebugDetails, Link, PhotoStage, Small, Subheading } from '#/components/ui'
import { mediaResource } from '#/media/types'
import { previewImage } from '#/media/images'
import { canCutPages, derivationText, type PageRange } from '#/media/page-extract'
import { PageRangeForm } from './PageRangeForm'

/** The file viewer's page stage: one height for every page, so the dialog never jumps. */
const PREVIEW_HEIGHT = 280

interface Props {
  labels: MediaIdentityLabels
  /** Each version's name as the rest of the app shows it. */
  names: MediaIdentityLabels
  /** The version a link opened the file at: marked and in view. */
  linkedVersionId?: string
  batchId: string
  evidence: MediaEvidenceDto
  disabled: boolean
  onCrop: (version: MediaVersionDto, page: number) => void
  /** Cutting pages out of a PDF; absent where it can't be offered. */
  extract?: {
    /** This file's crops and extracts, whose progress or refusal is said beside the document. */
    derivations: MediaSnapshotDto['derivations']
    disabled: boolean
    onExtract: (version: MediaVersionDto, range: PageRange) => Promise<boolean>
    onDirtyChange: (dirty: boolean) => void
  }
}

export function MediaEvidenceCard({
  batchId,
  evidence,
  disabled,
  onCrop,
  labels,
  names,
  linkedVersionId,
  extract,
}: Props) {
  const linked = useRef<HTMLDivElement>(null)
  useEffect(() => {
    linked.current?.scrollIntoView?.({ block: 'start' })
  }, [linkedVersionId])

  return (
    <Card>
      <Subheading>{labels.evidence.get(evidence.id)}</Subheading>
      {evidence.versions.map((version) => (
        <Version
          key={version.id}
          ref={version.id === linkedVersionId ? linked : undefined}
          role="group"
          aria-label={names.versions.get(version.id)}
          aria-current={version.id === linkedVersionId || undefined}
        >
          {version.id === linkedVersionId && (
            <strong>Linked version: {names.versions.get(version.id)}</strong>
          )}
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
          {canCutPages(version) && version.state !== 'ready' && (
            <Small>
              Too long or too large to preview. It can still be attached whole, or cut below.
            </Small>
          )}
          {extract && canCutPages(version) && (
            <>
              <PageRangeForm
                pageCount={version.pages.length}
                disabled={extract.disabled}
                onExtract={(range) => extract.onExtract(version, range)}
                onDirtyChange={extract.onDirtyChange}
              />
              {extract.derivations
                .filter((item) => item.state !== 'ready')
                .map((item) => (
                  <Small key={item.id} role="status">
                    {derivationText(item)}
                  </Small>
                ))}
            </>
          )}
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

  &[aria-current] {
    padding: ${space[4]};
    border: 2px solid ${color.accent};
    border-radius: ${radius.card};
  }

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
