import { SettingRow, Small } from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { TextArea } from '#/forms'
import { FieldMark, FieldProblem } from './FieldMark'
import { Stack } from './Stack'

const MAX_STYLE = 500

const KEYS = ['part_description_style'] as const

/** The Part description style agents follow. */
export function DescriptionStyleRow() {
  const { form, edited, busy } = useAgentsPageDraft()
  const length = [...form.watch('part_description_style')].length
  const tooLong = length > MAX_STYLE

  return (
    <SettingRow
      label="Part description style"
      help="A pattern agents follow, written in plain words. Applies to sessions queued after you save."
    >
      {({ named }) => (
        <Stack>
          <TextArea
            rows={3}
            {...named}
            readOnly={busy}
            aria-invalid={tooLong ? true : undefined}
            {...form.register('part_description_style', { onChange: edited })}
          />
          <Small role={tooLong ? 'alert' : undefined}>
            {length} of {MAX_STYLE} characters
            {tooLong
              ? ': shorten it to save.'
              : '. Each description stays within 250, InvenTree’s limit.'}
          </Small>
          <FieldMark keys={KEYS} />
          <FieldProblem keys={KEYS} />
        </Stack>
      )}
    </SettingRow>
  )
}
