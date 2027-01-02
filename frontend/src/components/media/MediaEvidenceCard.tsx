import type { MediaIdentityLabels } from '#/media/identity-labels'
import { useEffect, useRef } from 'react'
import styled from 'styled-components'
import { color, radius, space, typeVar } from '#/theme/generated/tokens'
import {
  webPageUrlAccepted,
  type MediaEvidenceDto,
  type MediaSnapshotDto,
  type MediaVersionDto,
} from '@invimport/contracts'
import { documentPage } from '@invimport/contracts/media'
import {
  Button,
  DebugDetails,
  EnlargeButton,
  EventTime,
  Link,
  PhotoStage,
  Small,
  Subheading,
} from '#/components/ui'
import { mediaResource } from '#/media/types'
import { previewImage } from '#/media/images'
import {
  canCutPages,
  derivationText,
  documentSizeText,
  unfinishedDerivations,
  versionStateText,
  type PageRange,
} from '#/media/page-extract'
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
      {evidence.fetched_from && <FetchedFrom {...evidence.fetched_from} />}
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
            {labels.versions.get(version.id)} · {versionStateText(version)}
          </Small>
          {version.pages.map((page) => (
            <figure key={page.page}>
              <Preview>
                <EnlargeButton
                  image={previewImage(batchId, page, 'zoom')}
                  alt={`${evidence.label}, ${version.kind}, page ${documentPage(version, page.page)}`}
                >
                  <PhotoStage
                    // Fitted within the stage's height, so a page shows no wider than this.
                    image={previewImage(
                      batchId,
                      page,
                      'card',
                      `min(100vw, ${Math.ceil((PREVIEW_HEIGHT * page.width) / page.height)}px)`,
                    )}
                    alt={`${evidence.label}, ${version.kind}, page ${documentPage(version, page.page)}`}
                    fit="contain"
                    fallback={
                      <Missing>
                        <span aria-hidden="true">▧</span>
                        {evidence.label}
                      </Missing>
                    }
                  />
                </EnlargeButton>
              </Preview>
              <figcaption>
                {page.width} × {page.height} source pixels · page {documentPage(version, page.page)}
              </figcaption>
              {version.kind === 'original' && (
                <Button disabled={disabled} onClick={() => onCrop(version, page.page)}>
                  Prepare crop / rotation
                </Button>
              )}
            </figure>
          ))}
          {documentSizeText(version) && <Small>{documentSizeText(version)}</Small>}
          {extract && canCutPages(version) && (
            <>
              <PageRangeForm
                pageCount={version.pages.length}
                disabled={extract.disabled}
                onExtract={(range) => extract.onExtract(version, range)}
                onDirtyChange={extract.onDirtyChange}
              />
              {unfinishedDerivations(extract.derivations).map((item) => (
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

/** Where Fetch PDF got a file, and when. */
function FetchedFrom({ url, fetched_at }: NonNullable<MediaEvidenceDto['fetched_from']>) {
  return (
    <Source>
      Fetched from{' '}
      {webPageUrlAccepted(url) ? (
        <Link href={url} target="_blank" rel="noopener noreferrer">
          {url}
        </Link>
      ) : (
        url
      )}{' '}
      · <EventTime at={fetched_at} />
    </Source>
  )
}

const Source = styled(Small)`
  overflow-wrap: anywhere;
`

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
