import { SettingRow, Small } from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { TextArea } from '#/forms'
import { SettingsCard } from '#/components/settings/SettingsCard'
import { FieldMark, FieldProblem } from './FieldMark'
import { Stack } from './Stack'

/** The batch instruction limit, so a copied instruction always fits. */
const MAX_INSTRUCTIONS = 8192

const KEYS = ['new_batch_instructions'] as const

/** Settings › Agents › Instructions: the text copied into each new batch's instructions. */
export function InstructionsForm() {
  const { form, edited, busy } = useAgentsPageDraft()
  // Counted in characters, as the server counts them.
  const tooLong = [...form.watch('new_batch_instructions')].length > MAX_INSTRUCTIONS

  return (
    <SettingsCard aria-label="Instructions">
      <SettingRow
        label="Instructions for every new batch"
        help="Copied into a new batch's instructions when it's created. Change them there for one batch; existing batches keep theirs."
      >
        {({ named }) => (
          <Stack>
            <TextArea
              rows={4}
              {...named}
              readOnly={busy}
              aria-invalid={tooLong ? true : undefined}
              aria-describedby={tooLong ? 'instructions-error' : undefined}
              {...form.register('new_batch_instructions', { onChange: edited })}
            />
            {tooLong && (
              <Small id="instructions-error" role="alert">
                Up to {MAX_INSTRUCTIONS.toLocaleString()} characters of plain text.
              </Small>
            )}
            <FieldMark keys={KEYS} />
            <FieldProblem keys={KEYS} />
          </Stack>
        )}
      </SettingRow>
    </SettingsCard>
  )
}
