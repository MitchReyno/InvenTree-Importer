import { useState } from 'react'
import styled from 'styled-components'
import type { MediaEvidenceDto } from '@invimport/contracts'
import { imageSizes } from '@invimport/contracts/media'
import { GlobalStyle } from '#/components/GlobalStyle'
import { Main, PageContent } from '#/components/AppLayout'
import { EvidenceViewer } from '#/components/operator/EvidenceViewer'
import { ProcessingImageCard } from '#/components/processing/images/ProcessingImageCard'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'

// One page per shape the viewer frames differently; preview ids name the shape for test routes.
const PAGES = {
  portrait: { width: 3024, height: 4032 },
  landscape: { width: 4032, height: 3024 },
  strip: { width: 3600, height: 400 },
  document: { width: 1240, height: 3200 },
} as const
type Shape = keyof typeof PAGES

function file(shape: Shape): MediaEvidenceDto {
  return {
    id: `evidence-${shape}`,
    label: `${shape}.jpg`,
    group_id: null,
    linked_subject_ids: [],
    versions: [
      {
        id: `version-${shape}`,
        evidence_id: `evidence-${shape}`,
        kind: 'original',
        digest: 'a'.repeat(64),
        byte_size: '10',
        media_type: shape === 'document' ? 'application/pdf' : 'image/jpeg',
        state: 'ready',
        decoder_build: 'fixture',
        recipe: null,
        pages: [
          {
            page: 1,
            ...PAGES[shape],
            sizes: imageSizes(PAGES[shape].width, PAGES[shape].height),
            preview_id: `shape-${shape}`,
          },
        ],
      },
    ],
  }
}

/** Review › Lots' observation list, standing in for the real one, which needs a batch. */
function Observations() {
  return (
    <Rail aria-label="Observations">
      <strong>This lot&apos;s observations</strong>
      {['Part number', 'Quantity', 'Manufacturer', 'Package'].map((label) => (
        <Row key={label}>{label}</Row>
      ))}
    </Rail>
  )
}

/** The evidence viewer for each page shape, with a rail, and the Processing › Images cards. */
export function EvidenceViewerProof() {
  const [shape, setShape] = useState<Shape>('portrait')
  return (
    <ServerStateProvider>
      <GlobalStyle />
      <PageContent $width="content">
        <Main>
          <h1>Evidence viewer by shape</h1>
          <fieldset>
            <legend>Page shape</legend>
            {(Object.keys(PAGES) as Shape[]).map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="shape"
                  checked={shape === value}
                  onChange={() => setShape(value)}
                />
                {value}
              </label>
            ))}
          </fieldset>
          <Pane data-proof="viewer">
            <EvidenceViewer
              key={shape}
              batchId="fixture"
              evidence={[file(shape)]}
              rail={<Observations />}
            />
          </Pane>
          <Cards data-proof="cards">
            {(Object.keys(PAGES) as Shape[]).map((value) => (
              <ProcessingImageCard
                key={value}
                batchId="fixture"
                source={file(value)}
                unavailable={false}
              />
            ))}
          </Cards>
        </Main>
      </PageContent>
    </ServerStateProvider>
  )
}

const Pane = styled.div`
  /* literal-allowed: the width of Review › Lots' evidence pane at desktop sizes */
  max-width: 760px;
`
const Rail = styled.section`
  display: grid;
  gap: 8px;
`
const Row = styled.div`
  padding: 8px 0;
  border-top: 1px solid currentColor;
  opacity: 0.8;
`
const Cards = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
  gap: 24px;
  margin-top: 32px;
`
