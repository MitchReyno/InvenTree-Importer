import { useId, useState } from 'react'
import styled from 'styled-components'
import { useQuery } from '@tanstack/react-query'
import type {
  RawOutputMetaDto,
  RawOutputTurnDto,
  RawOutputTurnListDto,
  RawOutputTurnSummaryDto,
} from '@invimport/contracts'
import { Button, Dialog, SegmentedControl, Spinner, StandingNote } from '#/components/ui'
import { useServerScope } from '#/context'
import { serverQueryKey } from '#/queries/scope'
import { worstStanding, type Standing } from '#/queries/standing'
import { color, radius, space, type, typeVar } from '#/theme/generated/tokens'

/** The two reads the dialog makes: an attempt's turn list, and one turn's text when it's shown. */
export type RawOutputReader = {
  rawOutput: (attemptId: string, signal?: AbortSignal) => Promise<RawOutputTurnListDto>
  rawOutputTurn: (
    attemptId: string,
    turn: string,
    signal?: AbortSignal,
  ) => Promise<RawOutputTurnDto>
}

type Stream = 'stdout' | 'stderr'

const STREAMS = [
  { id: 'stdout', label: 'stdout' },
  { id: 'stderr', label: 'stderr' },
]

const STATE_WORDS: Record<string, string> = {
  finished: 'finished',
  waiting_input: 'waiting for you',
  queued: 'queued again',
  failed: 'failed',
  interrupted: 'interrupted',
  waiting_for_login: 'waiting for sign-in',
  resume_unavailable: 'could not resume',
  cancelled: 'cancelled',
}

/**
 * Read only while the dialog is open: closing cancels a read in flight (each read takes its
 * query's signal) and keeps nothing. Live refreshes may read again while it's open, a failed read
 * included; the text shown always follows the list's latest availability.
 */
const OPEN_ONLY = { retry: false, gcTime: 0, staleTime: Infinity } as const

/** A turn's output is saved just after it ends, which no live hint says. */
const SAVE_RECHECK_MS = 3000

/** The newest turn has no output, which may only not be saved yet. */
const awaitsOutput = (list: RawOutputTurnListDto | undefined) => list?.turns[0]?.available === false

const NOT_SAVED =
  'No output is saved for this turn. It is saved shortly after a turn ends, and kept for 14 days.'

function bytes(count: number) {
  if (count < 1024) {
    return `${count} B`
  }
  if (count < 1024 * 1024) {
    return `${(count / 1024).toFixed(1)} KiB`
  }
  return `${(count / (1024 * 1024)).toFixed(1)} MiB`
}

/** Shown with every turn's text: only credentials the app knows or can recognise are replaced. */
const REDACTION_LIMIT =
  'Redaction is best effort: credentials the app issued or recognises are replaced, but a secret a tool printed in another form may not be.'

/** What the record left out or changed, in words, for the notes under the output. */
function outputNotes(meta: RawOutputMetaDto) {
  const notes: string[] = []
  if (meta.withheld) {
    notes.push(
      'This turn’s text was withheld: its credentials could not be confirmed, so the text could have held them.',
    )
  }
  if (meta.stdout.lines_omitted > 0) {
    notes.push(
      `${meta.stdout.lines_omitted} lines (${bytes(meta.stdout.bytes_omitted)}) from the middle of stdout were not kept.`,
    )
  }
  if (meta.stderr.bytes_omitted > 0) {
    notes.push(`The first ${bytes(meta.stderr.bytes_omitted)} of stderr were not kept.`)
  }
  if (meta.stdout.bytes_refused > 0) {
    const where = meta.withheld ? '' : '; markers in the text say where'
    notes.push(
      `${bytes(meta.stdout.bytes_refused)} of stdout the recorder refused were left out${where}.`,
    )
  }
  // Stderr's refusals leave no marker.
  if (meta.stderr.bytes_refused > 0) {
    notes.push(`${bytes(meta.stderr.bytes_refused)} of stderr the recorder refused were left out.`)
  }
  if (meta.redactions > 0) {
    notes.push(
      `${meta.redactions} credential ${meta.redactions === 1 ? 'value was' : 'values were'} replaced with placeholders.`,
    )
  }
  if (meta.incomplete) {
    notes.push('This record is marked incomplete, so some of the turn’s output may be missing.')
  }
  notes.push(REDACTION_LIMIT)
  return notes
}

/** Why a stream has no text to show, as far as the record's totals and flags say. */
function emptyText(meta: RawOutputMetaDto, stream: Stream) {
  const printed = meta[stream].bytes_read
  if (printed === 0) {
    return `Nothing was printed to ${stream}.`
  }
  const reason = meta.withheld ? 'Text was withheld' : 'No text was kept'
  return `${reason}: this turn printed ${bytes(printed)} to ${stream}.`
}

function turnLabel(turn: RawOutputTurnSummaryDto) {
  if (!turn.available) {
    return `Turn ${turn.turn} · no output saved`
  }
  return `Turn ${turn.turn} · ${STATE_WORDS[turn.settled_state] ?? turn.settled_state}`
}

/** How a read held by the open dialog stands; one never read says so in its own place. */
function heldStanding(read: { isError: boolean; fetchStatus: string }): Standing {
  if (read.isError || read.fetchStatus === 'paused') {
    return 'unavailable'
  }

  return read.fetchStatus === 'fetching' ? 'updating' : 'current'
}

function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  anchor.click()
  URL.revokeObjectURL(url)
}

/**
 * An attempt's raw provider output, read only while open: its newest turns, then one turn's
 * redacted stdout or stderr. It changes nothing, and keeps no text after it closes.
 */
export function RawOutputDialog({
  attemptId,
  reader,
  onClose,
}: {
  attemptId: string
  reader: RawOutputReader
  onClose: () => void
}) {
  const scope = useServerScope()
  const [chosenTurn, setChosenTurn] = useState<string>()
  const [stream, setStream] = useState<Stream>('stdout')
  const [copyMessage, setCopyMessage] = useState<string>()
  const turnSelectId = useId()

  const list = useQuery({
    queryKey: serverQueryKey(scope, 'raw-output-list', attemptId),
    queryFn: ({ signal }) => reader.rawOutput(attemptId, signal),
    refetchInterval: (query) => (awaitsOutput(query.state.data) ? SAVE_RECHECK_MS : false),
    ...OPEN_ONLY,
  })
  const turns = list.data?.turns ?? []
  const held = heldStanding(list)
  // A list rechecked every few seconds isn't said to be updating each time.
  const listStanding = held === 'updating' && awaitsOutput(list.data) ? 'current' : held
  // The newest turn by default: a current failure's turn is always the newest (`failure_turn`).
  // A chosen turn a refreshed list no longer holds falls back to the newest.
  const chosenListed = turns.some((turn) => turn.turn === chosenTurn)
  const shownTurn = chosenListed ? chosenTurn : turns[0]?.turn
  const shownSummary = turns.find((turn) => turn.turn === shownTurn)
  const turnRead = useQuery({
    queryKey: serverQueryKey(scope, 'raw-output-turn', attemptId, shownTurn ?? 'none'),
    queryFn: ({ signal }) => reader.rawOutputTurn(attemptId, shownTurn!, signal),
    enabled: shownSummary?.available === true,
    ...OPEN_ONLY,
  })
  const turnStanding = turnRead.data ? heldStanding(turnRead) : 'current'
  // A turn the latest list reads as unavailable shows no text, even one read before it expired.
  const turnText = shownSummary?.available && turnRead.data?.available ? turnRead.data : undefined
  const shownText = turnText ? turnText[stream] : ''
  const olderHidden = list.data ? BigInt(list.data.turn_count) > BigInt(turns.length) : false

  async function copyShown() {
    try {
      await navigator.clipboard.writeText(shownText)
      setCopyMessage(`Copied ${stream}.`)
    } catch {
      setCopyMessage("Couldn't copy: the browser refused clipboard access.")
    }
  }

  return (
    <Dialog
      title={
        <>
          Raw output <RawTag>raw output</RawTag>
        </>
      }
      onClose={onClose}
    >
      <Body>
        {list.isError && !list.data && <p role="status">Raw output is unavailable right now.</p>}
        {list.isPending && (
          <p role="status">
            <Spinner /> Loading turns…
          </p>
        )}
        {list.data && turns.length === 0 && (
          <p>
            {listStanding === 'current' && 'This session has no turns yet.'}
            <StandingNote standing={listStanding} />
          </p>
        )}
        {list.data && turns.length > 0 && (
          <>
            <TurnRow>
              <label htmlFor={turnSelectId}>Turn</label>
              <select
                id={turnSelectId}
                value={shownTurn}
                onChange={(event) => setChosenTurn(event.target.value)}
              >
                {turns.map((turn) => (
                  <option key={turn.turn} value={turn.turn}>
                    {turnLabel(turn)}
                  </option>
                ))}
              </select>
              <StandingNote standing={worstStanding([listStanding, turnStanding])} />
            </TurnRow>
            {olderHidden && (
              <Muted>
                Showing the newest {turns.length} of {list.data.turn_count} turns. Older turns are
                not shown.
              </Muted>
            )}
            {shownSummary && !shownSummary.available && listStanding === 'current' && (
              <p>{NOT_SAVED}</p>
            )}
            {shownSummary?.available && turnRead.isError && !turnRead.data && (
              <p role="status">This turn’s output is unavailable right now.</p>
            )}
            {shownSummary?.available && turnRead.isPending && (
              <p role="status">
                <Spinner /> Loading turn {shownTurn}…
              </p>
            )}
            {turnRead.data && !turnRead.data.available && turnStanding === 'current' && (
              <p>{NOT_SAVED}</p>
            )}
            {turnText && (
              <>
                <Toolbar>
                  <SegmentedControl
                    label="Stream"
                    options={STREAMS}
                    value={stream}
                    onChange={(id) => setStream(id as Stream)}
                  />
                  <Actions>
                    <Button size="sm" variant="ghost" onClick={() => void copyShown()}>
                      Copy
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => download(shownText, `turn-${turnText.turn}-${stream}.txt`)}
                    >
                      Download
                    </Button>
                  </Actions>
                </Toolbar>
                {copyMessage && <Muted role="status">{copyMessage}</Muted>}
                <Output aria-label={stream} tabIndex={0}>
                  {shownText || <Muted as="span">{emptyText(turnText.meta, stream)}</Muted>}
                </Output>
                <Notes aria-label="Notes on this output">
                  {outputNotes(turnText.meta).map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </Notes>
              </>
            )}
          </>
        )}
      </Body>
    </Dialog>
  )
}

const RawTag = styled.span`
  ${type.small}
  margin-left: ${space[2]};
  padding: 0 ${space[2]};
  border: 1px dashed ${color.devLine};
  border-radius: ${radius.sm};
  background: ${color.devBg};
  color: ${color.fg};
  vertical-align: middle;
`

const Body = styled.div`
  display: grid;
  gap: ${space[3]};
  min-width: 0;
  width: min(72rem, 100%);
  p {
    margin: 0;
  }
`

const TurnRow = styled.div`
  display: flex;
  align-items: center;
  gap: ${space[3]};
`

const Muted = styled.p`
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`

const Toolbar = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[2]};
`

const Actions = styled.div`
  display: flex;
  gap: ${space[2]};
  margin-left: auto;
`

const Output = styled.pre`
  ${type.mono}
  margin: 0;
  max-height: 60vh;
  overflow: auto;
  padding: ${space[3]};
  border: 1px solid ${color.line};
  border-radius: ${radius.sm};
  background: ${color.surface};
  white-space: pre-wrap;
  overflow-wrap: anywhere;
`

const Notes = styled.ul`
  margin: 0;
  padding-left: ${space[5]};
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`
