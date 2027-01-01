import styled from 'styled-components'
import type { CaptureSnapshotDto, ManualRunDto } from '@invimport/contracts'
import {
  filesLine,
  filesOffered,
  filesUnattached,
  recordShown,
  type RecordFiles,
} from '#/changes/provenance-files'
import { archiveOutcome } from '#/changes/evidence-archive'
import { waitReason } from '#/changes/runner-waits'
import { Link, Small, Summary } from '#/components/ui'
import type { ApprovalTarget } from '#/header/approval-target'
import type { RunAction } from '#/manual/types'
import { color, space } from '#/theme/generated/tokens'
import { CommandButton } from './CommandButton'
import { LeftOutFiles } from './LeftOutFiles'

interface Props {
  files: RecordFiles
  run: ManualRunDto
  batch: CaptureSnapshotDto
  busy: boolean
  command: (action: Extract<RunAction, 'attachRecordFiles' | 'stopRecordFiles'>) => void
  targetUrl: string | null
  writesTo?: ApprovalTarget
}

/**
 * A round's provenance files and its order's archive: what is attached, and why any isn't. They
 * change nothing of the round.
 */
export function ProvenanceFiles({ files, run, batch, busy, command, targetUrl, writesTo }: Props) {
  const line = filesLine(files)
  if (!line) {
    return null
  }
  const offered = filesOffered(files)
  const unattached = filesUnattached(files, run.cancellation_requested)
  const archive = archiveOutcome(files)
  const whose = `round ${run.round_number}’s files`

  return (
    <Block>
      <Line>
        <span>{line}</span>
        {offered === 'attach' && (
          <CommandButton
            aria-label={`Try again to attach ${whose}`}
            disabled={busy}
            onClick={() => command('attachRecordFiles')}
          >
            Try again
          </CommandButton>
        )}
        {offered === 'stop' && (
          <CommandButton
            aria-label={`Stop attaching ${whose}`}
            disabled={busy}
            onClick={() => command('stopRecordFiles')}
          >
            Stop
          </CommandButton>
        )}
      </Line>
      {files.waiting_on && (
        <Small>
          {waitReason(files.waiting_on, {
            waits: 'files',
            writesTo,
            capability: run.capability,
          })}
        </Small>
      )}
      {files.round_archive && archive && (
        <Archive>
          <span>{archive.line}</span>
          {archive.again && <Small>{archive.again}</Small>}
          <LeftOutFiles files={files.round_archive.left_out} />
        </Archive>
      )}
      {unattached && (
        <details>
          <Summary>{unattached.summary}</Summary>
          {unattached.groups.map(({ reason, why, files: of }) => (
            <Group key={reason}>
              <Small>{why}</Small>
              <Records aria-label={why}>
                {of.map((file) => {
                  const { name, path } = recordShown(file, run, batch)
                  return (
                    <li key={`${file.model}:${file.pk}`}>
                      {targetUrl && path ? <Link href={`${targetUrl}${path}`}>{name}</Link> : name}
                    </li>
                  )
                })}
              </Records>
            </Group>
          ))}
          {unattached.notes.map((note) => (
            <Small key={note}>{note}</Small>
          ))}
        </details>
      )}
    </Block>
  )
}

const Block = styled.div`
  padding: ${space[6]} 0;
  border-top: 1px solid ${color.line};
`
const Line = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[4]};
`
const Archive = styled.div`
  display: grid;
  gap: ${space[2]};
  margin: ${space[4]} 0;
`
const Group = styled.div`
  margin-bottom: ${space[4]};
`
const Records = styled.ul`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[2]} ${space[6]};
  margin: ${space[2]} 0 0;
  padding: 0;
  list-style: none;
  overflow-wrap: anywhere;
`
