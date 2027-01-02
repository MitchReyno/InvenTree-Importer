import styled from 'styled-components'
import type { SessionHistoryEntryDto, SessionHistoryLinkDto } from '@invimport/contracts'
import { Small } from '#/components/ui'
import { citedSources, viewedPhotos } from '#/processing/session-history'
import { color, radius, space, type } from '#/theme/generated/tokens'
import { HistoryLink, type HistoryContext } from '#/components/processing/history/HistoryLink'

const NOT_LOADED = {
  remain: 'Older entries are not loaded yet, so earlier ones may be missing.',
  possible: 'Older history can still be checked, so earlier ones may be missing.',
}

/**
 * The photos the session was sent and the sources it cited, from the entries loaded so far,
 * saying so while older entries remain to load. A list with nothing in it isn't shown.
 */
export function SessionPagePanels({
  entries,
  older,
  context,
}: {
  entries: readonly SessionHistoryEntryDto[]
  /** Older entries are known to remain, or a check could still find some. */
  older?: keyof typeof NOT_LOADED
  context: HistoryContext
}) {
  const photos = viewedPhotos(entries)
  const viewed = new Set(photos.map(({ link }) => versionOf(link)))
  // A photo it both viewed and cited is listed once, as viewed, whichever page each link opens.
  const sources = citedSources(entries).filter(
    ({ link }) => link.kind !== 'capture_evidence' || !viewed.has(link.version_id),
  )
  if (photos.length === 0 && sources.length === 0 && !older) {
    return null
  }
  return (
    <Side>
      {(photos.length > 0 || older) && (
        <Panel aria-label="Photos it viewed">
          <h3>Photos it viewed</h3>
          {older && <Small>{NOT_LOADED[older]}</Small>}
          <ul>
            {photos.map((photo) => (
              <li key={JSON.stringify(photo.link)}>
                <HistoryLink link={photo.link} context={context} labelOnly />
                {photo.views > 1 && <Small> · {photo.views} views</Small>}
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {(sources.length > 0 || older) && (
        <Panel aria-label="Sources it cited">
          <h3>Sources it cited</h3>
          {older && <Small>{NOT_LOADED[older]}</Small>}
          <ul>
            {sources.map((source) => (
              <li key={JSON.stringify(source.link)}>
                <HistoryLink link={source.link} context={context} labelOnly />
              </li>
            ))}
          </ul>
        </Panel>
      )}
    </Side>
  )
}

function versionOf(link: SessionHistoryLinkDto) {
  return link.kind === 'capture_evidence' ? link.version_id : undefined
}

const Side = styled.aside`
  display: grid;
  gap: ${space[5]};
  min-width: 0;
`

const Panel = styled.section`
  display: grid;
  gap: ${space[3]};
  padding: ${space[5]};
  border: 1px solid ${color.line};
  border-radius: ${radius.card};
  background: ${color.surface};
  min-width: 0;
  overflow-wrap: anywhere;
  h3 {
    ${type.h3}
    margin: 0;
  }
  ul {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: ${space[2]};
  }
`
