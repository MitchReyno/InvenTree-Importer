import styled from 'styled-components'
import type { UseFormRegister } from 'react-hook-form'
import { SEAL_STATES } from '@invimport/contracts'
import { Small } from '#/components/ui'
import { TextField } from '#/forms'
import type { SettingsValues } from '#/capture/settings-model'
import { space, type } from '#/theme/generated/tokens'

type Props = {
  register: UseFormRegister<SettingsValues>
  /** Why the defaults can't be saved yet; the other settings wait for them too. */
  problem: string | null
  /** Typing waits for the idle debounce; a choice saves at once. */
  onText: () => void
  onChoice: () => void
}

/** Stock details every lot takes unless it sets its own; its tags add to the lot's. */
export function StockDefaults({ register, problem, onText, onChoice }: Props) {
  return (
    <Group>
      <Legend>Stock defaults for every lot</Legend>
      <Small>A lot’s own value replaces these; its tags add to them.</Small>
      <Grid>
        <TextField
          label="Stock batch"
          maxLength={100}
          {...register('stock.batch', { onChange: onText })}
        />
        <TextField
          label="Stock tags"
          help="Separate tags with commas."
          {...register('stock.tags', { onChange: onText })}
        />
        <TextField
          label="Packaging"
          maxLength={50}
          {...register('stock.packaging', { onChange: onText })}
        />
        <TextField as="select" label="Seal" {...register('stock.seal', { onChange: onChoice })}>
          <option value="">Not stated</option>
          {SEAL_STATES.map((seal) => (
            <option key={seal} value={seal}>
              {seal}
            </option>
          ))}
        </TextField>
        <TextField
          label="Currency"
          help="For unit prices that name none, such as AUD."
          maxLength={3}
          {...register('stock.currency', { onChange: onText })}
        />
      </Grid>
      {problem && <Small role="alert">{problem}</Small>}
    </Group>
  )
}

const Group = styled.fieldset`
  display: grid;
  gap: ${space[4]};
  min-width: 0;
  margin: 0;
  padding: 0;
  border: none;
`

const Legend = styled.legend`
  margin-bottom: ${space[2]};
  ${type.h3}
`

const Grid = styled.div`
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
  gap: ${space[5]};
`
