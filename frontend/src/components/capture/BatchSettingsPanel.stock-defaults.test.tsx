import { act, screen, within } from '@testing-library/react'
import { expect, test } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { deferred } from '#/test/deferred'
import { fixtureScope, render } from '#/test/render'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import {
  batch,
  Host,
  idle,
  installBatchSettingsPanelTest,
  nextSnapshot,
  type Save,
  saves,
  settle,
  setup,
} from '#/test/batch-settings-panel'

installBatchSettingsPanelTest()

const NO_STOCK_DEFAULTS = {
  batch: { mode: 'unset' },
  tags: { mode: 'unset' },
  packaging: { mode: 'unset' },
  currency: { mode: 'unset' },
}

/** The defaults a save sent, without the base they were edited from. */
function sentDefaults(save: Save) {
  const { base: _base, ...defaults } = save.change.stock_defaults ?? { base: {} }
  return defaults
}

/** The snapshot after a save, with the stock defaults the server then holds: those it wrote. */
function savedWithStock(base: CaptureSnapshotDto, save: Save): CaptureSnapshotDto {
  const defaults = Object.fromEntries(
    Object.entries(sentDefaults(save)).filter(([, value]) => value.mode !== 'unset'),
  )
  return { ...nextSnapshot(base, save), stock: { defaults, lots: base.stock.lots } }
}

test('stock defaults for every lot autosave with the batch settings, each save sending them all', async () => {
  const { user, panel, title } = setup()
  await user.type(title, '!')
  await user.tab()
  await settle()
  // Unchanged defaults write nothing, so a batch without any sends them all unset, from unset.
  expect(saves[0].change.stock_defaults).toEqual({ ...NO_STOCK_DEFAULTS, base: NO_STOCK_DEFAULTS })
  await act(async () => saves[0].resolve(savedWithStock(batch, saves[0])))
  await settle()

  const stock = within(panel).getByRole('group', { name: 'Stock defaults for every lot' })
  await user.type(within(stock).getByRole('textbox', { name: 'Stock batch' }), '8231')
  await user.type(within(stock).getByRole('textbox', { name: 'Stock tags' }), 'NOS, surplus')
  await user.type(within(stock).getByRole('textbox', { name: 'Currency' }), 'aud')
  await user.tab()
  await idle()
  // Input typed while a save is in flight is sent once that save is acknowledged, from the
  // defaults that save left: the operator's own, so the server doesn't refuse them as changed.
  for (let index = 1; index < saves.length; index += 1) {
    const save = saves[index]
    await act(async () => save.resolve(savedWithStock(batch, save)))
    await idle()
  }
  expect(saves.length).toBeGreaterThan(2)
  expect(sentDefaults(saves.at(-1)!)).toEqual({
    batch: { mode: 'set', value: '8231' },
    tags: { mode: 'set', value: ['NOS', 'surplus'] },
    packaging: { mode: 'unset' },
    currency: { mode: 'set', value: 'AUD' },
  })
  expect(saves.at(-1)?.change.stock_defaults?.base).toEqual(sentDefaults(saves.at(-2)!))
})

test('a stock default saved once can be cleared again', async () => {
  const { user, panel } = setup()
  const stock = within(panel).getByRole('group', { name: 'Stock defaults for every lot' })
  const field = within(stock).getByRole('textbox', { name: 'Stock batch' })
  await user.type(field, '8231')
  await user.tab()
  await idle()
  for (let index = 0; index < saves.length; index += 1) {
    const save = saves[index]
    await act(async () => save.resolve(savedWithStock(batch, save)))
    await idle()
  }
  expect(saves.at(-1)?.change.stock_defaults?.batch).toEqual({ mode: 'set', value: '8231' })
  const sent = saves.length

  await user.clear(field)
  await user.tab()
  await idle()
  expect(saves.length).toBe(sent + 1)
  expect(saves.at(-1)?.change.stock_defaults).toEqual({
    ...NO_STOCK_DEFAULTS,
    base: { ...NO_STOCK_DEFAULTS, batch: { mode: 'set', value: '8231' } },
  })
})

const withCurrency = (currency: string, revision: string) =>
  ({
    ...batch,
    revision,
    stock: { defaults: { currency: { mode: 'set', value: currency } }, lots: [] },
  }) as unknown as CaptureSnapshotDto

/** The operator's save meets a newer revision, and they keep their edits over it. */
async function keepOverNewer(user: ReturnType<typeof setup>['user']) {
  await idle()
  await act(async () => saves[0].reject(new IntakeRequestError(412, 'revision_conflict')))
  await settle()
  await user.click(
    screen.getByRole('button', { name: 'Keep my edits and save them over the newer version' }),
  )
  await settle()
}

test('a default the operator left alone follows one saved since, with no conflict', async () => {
  let read = withCurrency('AUD', '5')
  const { user, panel, title } = setup({ read: async () => read })
  await user.type(title, ' A')
  await keepOverNewer(user)
  const stock = within(panel).getByRole('group', { name: 'Stock defaults for every lot' })
  expect(within(stock).queryByRole('group', { name: /changed since/ })).toBeNull()
  expect(within(stock).getByRole('textbox', { name: 'Currency' })).toHaveValue('AUD')
  expect(saves[1]).toMatchObject({
    revision: '5',
    change: { settings: { title: { value: 'Two packets A' } } },
  })
  expect(saves[1].change.stock_defaults).toMatchObject({
    currency: { mode: 'set', value: 'AUD' },
    base: { currency: { mode: 'set', value: 'AUD' } },
  })

  // Saved again before this save arrived: the refusal reads it, follows it and resends.
  read = withCurrency('USD', '5')
  await act(async () =>
    saves[1].reject(new IntakeRequestError(409, 'stock_field_changed', undefined, ['currency'])),
  )
  await settle()
  expect(within(stock).queryByRole('group', { name: /changed since/ })).toBeNull()
  expect(saves).toHaveLength(3)
  expect(saves[2]).toMatchObject({ revision: '5' })
  expect(saves[2].change.stock_defaults).toMatchObject({
    currency: { mode: 'set', value: 'USD' },
    base: { currency: { mode: 'set', value: 'USD' } },
  })
})

/** The operator typed NZD while another client saved AUD; nothing is sent until they choose. */
async function changedBoth(user: ReturnType<typeof setup>['user'], panel: HTMLElement) {
  const stock = within(panel).getByRole('group', { name: 'Stock defaults for every lot' })
  await user.type(within(stock).getByRole('textbox', { name: 'Currency' }), 'NZD')
  await keepOverNewer(user)
  expect(saves).toHaveLength(1)
  const changed = within(stock).getByRole('group', {
    name: 'Currency changed since you started editing',
  })
  expect(changed).toHaveTextContent('now AUD')
  expect(within(stock).getByRole('textbox', { name: 'Currency' })).toHaveValue('NZD')
  return changed
}

test('a default the operator changed that was saved since is shown, and they keep their own', async () => {
  const { user, panel } = setup({ read: async () => withCurrency('AUD', '5') })
  const changed = await changedBoth(user, panel)
  await user.click(within(changed).getByRole('button', { name: 'Keep mine' }))
  await idle()
  expect(saves).toHaveLength(2)
  expect(saves[1]).toMatchObject({ revision: '5' })
  expect(saves[1].change.stock_defaults).toMatchObject({
    currency: { mode: 'set', value: 'NZD' },
    base: { currency: { mode: 'set', value: 'AUD' } },
  })
})

test('a lost save is sent again as it was, though the defaults it stood on were read since', async () => {
  const reading = deferred<CaptureSnapshotDto>()
  const { user, title } = setup({ read: () => reading.promise })
  await user.type(title, ' A')
  await idle()
  await act(async () =>
    saves[0].reject(new IntakeRequestError(409, 'stock_field_changed', undefined, ['currency'])),
  )

  // The refusal's read is still on its way when the next save goes and its reply is lost.
  await user.type(title, ' B')
  await idle()

  const sent = ({ change, revision, key }: Save) => structuredClone({ change, revision, key })

  const lost = sent(saves[1])
  await act(async () => saves[1].reject(new TypeError('network')))
  await act(async () => reading.resolve(withCurrency('AUD', '5')))
  await settle()

  await user.click(screen.getByRole('button', { name: 'Retry the same save' }))
  await settle()
  expect(saves).toHaveLength(3)
  expect(sent(saves[2])).toEqual(lost)
})

test('a default the operator changed that was saved since can be taken in place of theirs', async () => {
  const { user, panel } = setup({ read: async () => withCurrency('AUD', '5') })
  const changed = await changedBoth(user, panel)
  await user.click(within(changed).getByRole('button', { name: 'Take the new value' }))
  await idle()
  const stock = within(panel).getByRole('group', { name: 'Stock defaults for every lot' })
  expect(within(stock).getByRole('textbox', { name: 'Currency' })).toHaveValue('AUD')
  expect(saves[1].change.stock_defaults).toMatchObject({
    currency: { mode: 'set', value: 'AUD' },
    base: { currency: { mode: 'set', value: 'AUD' } },
  })
})

test('stock defaults say they are not applied only when the deployment reports so', () => {
  const note = (stock_details?: boolean) => {
    const cache = createServerQueryClient()
    if (stock_details !== undefined) {
      cache.setQueryData(serverQueryKey(fixtureScope, 'header-connection'), {
        target: { writes: 'owned_test', stock_details },
      })
    }
    const view = render(<Host />, { cache })
    const text = view.getByRole('group', { name: 'Stock defaults for every lot' }).textContent
    view.unmount()
    return text
  }

  expect(note(false)).toContain('Not applied by this deployment yet')
  expect(note(true)).not.toContain('Not applied')
  // Until the connection has answered, it isn't known.
  expect(note()).not.toContain('Not applied')
})

test('clearing a default currency a lot’s price uses is held back with its reason', async () => {
  const lot = (n: number, retired: boolean) => ({
    id: `60000000-0000-4000-8000-00000000000${n}`,
    label: retired ? 'Split tube' : 'Tube of 68000s',
    revision: '1',
    contribution_key: `70000000-0000-4000-8000-00000000000${n}`,
    part_subject_id: null,
    quantity: { mode: 'set', value: '12' },
    location: { mode: 'inherit' },
    ...(retired ? { retired: true } : {}),
  })

  const priced = (n: number) => ({
    lot_id: `60000000-0000-4000-8000-00000000000${n}`,
    price: { mode: 'set', value: { amount: '0.35' } },
  })

  const initial = {
    ...batch,
    lots: [lot(1, false), lot(2, true)],
    stock: { defaults: { currency: { mode: 'set', value: 'AUD' } }, lots: [priced(1), priced(2)] },
  } as unknown as CaptureSnapshotDto
  const { user, panel } = setup({ initial })
  const stock = within(panel).getByRole('group', { name: 'Stock defaults for every lot' })
  await user.clear(within(stock).getByRole('textbox', { name: 'Currency' }))
  await user.tab()
  await idle()
  expect(within(stock).getByRole('alert').textContent).toMatch(
    /Tube of 68000s has a unit price that uses the default currency/,
  )
  expect(saves).toHaveLength(0)
})
