import type { UseFormRegister } from 'react-hook-form'
import styled from 'styled-components'

import { SEAL_STATES, type StockDefaultField } from '@invimport/contracts'

import type { SettingsValues } from '#/capture/settings-model'
import { Small } from '#/components/ui'
import { TextField } from '#/forms'
import type { StockConflict } from '#/records/stock-details'
import { space, type } from '#/theme/generated/tokens'

import { StockFieldChanged } from './StockFieldChanged'

type Props = {
  register: UseFormRegister<SettingsValues>
  /** Why the defaults can't be saved yet; the other settings wait for them too. */
  problem: string | null
  /** Defaults saved by someone else since these fields took them, which they would change. */
  conflicts: StockConflict<StockDefaultField>[]
  /** This deployment adds stock without its stock details. */
  unapplied: boolean
  /** A save is in flight or unconfirmed, so a conflict can't be resolved yet. */
  resolving: boolean
  /** Typing waits for the idle debounce; a choice saves at once. */
  onText: () => void
  onChoice: () => void
  onKeep: (field: StockDefaultField) => void
  onTake: (field: StockDefaultField) => void
}

/** Stock details every lot takes unless it sets its own; its tags add to the lot's. */
export function StockDefaults({
  register,
  problem,
  conflicts,
  unapplied,
  resolving,
  onText,
  onChoice,
  onKeep,
  onTake,
}: Props) {
  const changed = (field: StockDefaultField, label: string) => {
    const conflict = conflicts.find((item) => item.field === field)
    return (
      conflict && (
        <StockFieldChanged
          label={label}
          now={conflict.now}
          disabled={resolving}
          onKeep={() => onKeep(field)}
          onTake={() => onTake(field)}
        />
      )
    )
  }

  return (
    <Group>
      <Legend>Stock defaults for every lot</Legend>
      <Small>A lot’s own value replaces these; its tags add to them.</Small>
      {unapplied && (
        <Small>
          Not applied by this deployment yet: stock is added to InvenTree without these details.
          They are kept with the batch.
        </Small>
      )}
      <Grid>
        <TextField
          label="Stock batch"
          maxLength={100}
          {...register('stock.batch', { onChange: onText })}
        />
        {changed('batch', 'Stock batch')}
        <TextField
          label="Stock tags"
          help="Separate tags with commas."
          {...register('stock.tags', { onChange: onText })}
        />
        {changed('tags', 'Stock tags')}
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
        {changed('packaging', 'Packaging')}
        <TextField
          label="Currency"
          help="For unit prices that name none, such as AUD."
          maxLength={3}
          {...register('stock.currency', { onChange: onText })}
        />
        {changed('currency', 'Currency')}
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
