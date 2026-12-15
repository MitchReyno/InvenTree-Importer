import type { ReactNode } from 'react'

import type { AgentSettingsDto } from '@invimport/contracts'

import { SettingsCard } from '#/components/settings/SettingsCard'
import { NumberStepper, SettingRow, Small } from '#/components/ui'

import { AgentAutosaveStatus } from './AgentAutosaveStatus'
import { AgentSubsection } from './AgentSubsection'
import type { FieldKey } from './settings-fields'
import { Stack } from './Stack'
import { useSubsectionForm, type SubsectionFormProps } from './useSubsectionForm'

const MIN_SESSIONS = 1
const MAX_SESSIONS = 8
const MIN_LOTS = 1
const MAX_LOTS = 20

type Values = { sessions: number; researchLots: number; imagesLots: number }

const KEYS: readonly FieldKey[] = [
  'session_concurrency',
  'lots_per_session.research',
  'lots_per_session.images',
]

const read = (settings: AgentSettingsDto): Values => ({
  sessions: settings.session_concurrency,
  researchLots: settings.lots_per_session.research,
  imagesLots: settings.lots_per_session.images,
})

const write = ({ sessions, researchLots, imagesLots }: Values) => ({
  session_concurrency: sessions,
  lots_per_session: { research: researchLots, images: imagesLots },
})

const LOT_STEPPERS = [
  {
    field: 'researchLots',
    label: 'Lots per Research session',
    help: 'Research sessions take up to this many lots of the same mode; running sessions keep theirs.',
  },
  {
    field: 'imagesLots',
    label: 'Lots per Images session',
    help: 'Images sessions take up to this many lots of the same mode; running sessions keep theirs.',
  },
] as const

/**
 * Settings › Agents › Sessions: how many sessions run turns at once, for both providers, and how
 * many lots each new Research or Images session takes.
 */
export function SessionsForm({
  slots,
  pause,
  ...props
}: SubsectionFormProps & {
  /** Slot use beside the stepper, from the agent sessions list. */
  slots: ReactNode
  /** The Pause all agents row. */
  pause: ReactNode
}) {
  const { form, markEdited, autosave } = useSubsectionForm<Values>({
    ...props,
    id: 'sessions',
    read,
    write,
    keys: KEYS,
  })

  return (
    <AgentSubsection
      id="sessions"
      status={
        <AgentAutosaveStatus
          label="Sessions"
          state={autosave.state}
          revision={autosave.revision}
          onRetry={autosave.retry}
          onReload={autosave.reload}
        />
      }
    >
      <SettingsCard aria-label="Sessions">
        <SettingRow
          label="Sessions at once"
          help="Across all batches and both providers. Sessions waiting for you hold no slot."
        >
          <Stack>
            <NumberStepper
              label="Sessions at once"
              value={form.watch('sessions')}
              min={MIN_SESSIONS}
              max={MAX_SESSIONS}
              onChange={(value) => {
                // A stepper fires no input event, so it reports its edit itself.
                form.setValue('sessions', value, { shouldDirty: true })
                markEdited('auto')
              }}
            />
            {slots}
            <Small>
              Lowering it lets running turns finish; queued sessions wait for a free slot.
            </Small>
          </Stack>
        </SettingRow>
        {LOT_STEPPERS.map(({ field, label, help }) => (
          <SettingRow key={field} label={label} help={help}>
            <NumberStepper
              label={label}
              value={form.watch(field)}
              min={MIN_LOTS}
              max={MAX_LOTS}
              onChange={(value) => {
                form.setValue(field, value, { shouldDirty: true })
                markEdited('auto')
              }}
            />
          </SettingRow>
        ))}
        {pause}
      </SettingsCard>
    </AgentSubsection>
  )
}
