import { useId } from 'react'
import styled from 'styled-components'
import {
  OPTIONAL_IMPORTANT_FIELDS,
  type AgentSettingsDto,
  type FieldAnswerDto,
} from '@invimport/contracts'
import { LockIcon, SettingRow, Small, Switch } from '#/components/ui'
import { useAgentsPageDraft } from '#/context'
import { color, space } from '#/theme/generated/tokens'
import { SettingsCard } from '#/components/settings/SettingsCard'
import { AgentSubsection } from './AgentSubsection'
import { FieldMark } from './FieldMark'
import { Stack } from './Stack'

const LEAD =
  'What happens to a value Examine isn’t sure of. A change here applies to every batch straight away.'

const LOW_CHOICES: { id: AgentSettingsDto['low_confidence']; label: string; help: string }[] = [
  {
    id: 'provisional',
    label: 'Use it, marked unconfirmed',
    help: 'Work carries on. You confirm it before approving the lot.',
  },
  {
    id: 'holding',
    label: 'Wait for my answer if the field is important',
    help: 'Fields that aren’t important still use the value.',
  },
]

const FIELD_LABELS: Record<FieldAnswerDto['field'], string> = {
  quantity: 'Quantity',
  packaging: 'Packaging',
  date_code: 'Date code',
  condition: 'Condition',
}

const ALWAYS = ['MPN', 'Manufacturer']

/** Settings › Agents › Unsure values: what a Low value does, and which fields matter. */
export function UnsureValuesForm() {
  const { form, edited } = useAgentsPageDraft()
  const name = useId()
  const low = form.watch('low_confidence')
  const important = form.watch('important_fields')

  return (
    <AgentSubsection id="confidence" lead={LEAD}>
      <SettingsCard aria-label="Unsure values">
        <SettingRow label="When confidence is Low" help="You are asked about the value either way.">
          {({ named }) => (
            <Stack>
              <Choices role="radiogroup" {...named}>
                {LOW_CHOICES.map((choice) => (
                  <Choice key={choice.id}>
                    <input
                      type="radio"
                      name={name}
                      checked={low === choice.id}
                      aria-describedby={`${name}-${choice.id}`}
                      onChange={() => {
                        form.setValue('low_confidence', choice.id, { shouldDirty: true })
                        edited()
                      }}
                    />
                    <span>{choice.label}</span>
                    <Small id={`${name}-${choice.id}`}>{choice.help}</Small>
                  </Choice>
                ))}
              </Choices>
              <FieldMark keys={['low_confidence']} />
            </Stack>
          )}
        </SettingRow>
        <SettingRow
          label="Important fields"
          help="One Examine can’t read waits for your answer. A High value with no sources is marked unconfirmed."
        >
          <Stack>
            <Fields>
              {ALWAYS.map((label) => (
                <Field key={label}>
                  <Fixed>
                    <LockIcon width={16} height={16} />
                    {label}
                  </Fixed>
                  <Small>Always important</Small>
                </Field>
              ))}
              {OPTIONAL_IMPORTANT_FIELDS.map((field) => (
                <Field key={field}>
                  <Switch
                    label={FIELD_LABELS[field]}
                    checked={important.includes(field)}
                    onChange={(checked) => {
                      const others = important.filter((item) => item !== field)
                      const next = checked ? [...others, field] : others
                      form.setValue('important_fields', next, { shouldDirty: true })
                      edited()
                    }}
                  />
                  {field === 'quantity' && <Small>Holds approval only</Small>}
                </Field>
              ))}
            </Fields>
            <FieldMark keys={['important_fields']} />
          </Stack>
        </SettingRow>
      </SettingsCard>
    </AgentSubsection>
  )
}

const Choices = styled.div`
  display: grid;
  gap: ${space[5]};
`

const Choice = styled.label`
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: ${space[1]} ${space[4]};
  align-items: baseline;
  cursor: pointer;
  small {
    grid-column: 2;
  }
`

const Fields = styled.ul`
  display: grid;
  gap: ${space[5]};
  margin: 0;
  padding: 0;
  list-style: none;
`

const Field = styled.li`
  display: grid;
  grid-template-columns: minmax(0, 160px) minmax(0, 1fr);
  gap: ${space[4]};
  align-items: center;
`

/** The icon takes a switch's width, so the names line up. */
const Fixed = styled.span`
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr);
  gap: ${space[4]};
  align-items: center;
  svg {
    justify-self: center;
    color: ${color.muted};
  }
`
