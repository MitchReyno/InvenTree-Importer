import type { ReactNode } from 'react'
import { NumberStepper, SettingRow, Small } from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { SettingsCard } from '#/components/settings/SettingsCard'
import { AgentSubsection } from './AgentSubsection'
import { FieldMark } from './FieldMark'
import { Stack } from './Stack'

const MIN_SESSIONS = 1
const MAX_SESSIONS = 8
const MIN_LOTS = 1
const MAX_LOTS = 20

const LOT_STEPPERS = [
  {
    stage: 'research',
    label: 'Lots per Research session',
    help: 'Research sessions take up to this many lots of the same mode; running sessions keep theirs.',
  },
  {
    stage: 'images',
    label: 'Lots per Images session',
    help: 'Images sessions take up to this many lots of the same mode; running sessions keep theirs.',
  },
] as const

/**
 * Settings › Agents › Sessions: how many sessions run turns at once, for both providers, and how
 * many lots each new Research or Images session takes. Pause all acts at once, outside the draft.
 */
export function SessionsForm({
  slots,
  pause,
}: {
  /** Slot use beside the stepper, from the agent sessions list. */
  slots: ReactNode
  /** The Pause all agents row. */
  pause: ReactNode
}) {
  const { form, edited } = useAgentsPageDraft()

  return (
    <AgentSubsection id="sessions">
      <SettingsCard aria-label="Sessions">
        <SettingRow
          label="Sessions at once"
          help="Across all batches and both providers. Sessions waiting for you hold no slot."
        >
          <Stack>
            <NumberStepper
              label="Sessions at once"
              value={form.watch('session_concurrency')}
              min={MIN_SESSIONS}
              max={MAX_SESSIONS}
              onChange={(value) => {
                // A stepper fires no input event, so it reports its edit itself.
                form.setValue('session_concurrency', value, { shouldDirty: true })
                edited()
              }}
            />
            <FieldMark keys={['session_concurrency']} />
            {slots}
            <Small>
              Lowering it lets running turns finish; queued sessions wait for a free slot.
            </Small>
          </Stack>
        </SettingRow>
        {LOT_STEPPERS.map(({ stage, label, help }) => (
          <SettingRow key={stage} label={label} help={help}>
            <Stack>
              <NumberStepper
                label={label}
                value={form.watch(`lots_per_session.${stage}`)}
                min={MIN_LOTS}
                max={MAX_LOTS}
                onChange={(value) => {
                  form.setValue(`lots_per_session.${stage}`, value, { shouldDirty: true })
                  edited()
                }}
              />
              <FieldMark keys={[`lots_per_session.${stage}`]} />
            </Stack>
          </SettingRow>
        ))}
        {pause}
      </SettingsCard>
    </AgentSubsection>
  )
}
