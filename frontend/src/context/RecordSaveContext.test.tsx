import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'
import {
  ClosedFormContext,
  ReloadContext,
  useRecordReload,
  useRetryReload,
} from './RecordSaveContext'

const load = async () => true

const draw = (closed: boolean) =>
  renderHook(() => ({ reload: useRecordReload(), retry: useRetryReload() }), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <ReloadContext.Provider value={load}>
        <ClosedFormContext.Provider value={closed}>{children}</ClosedFormContext.Provider>
      </ReloadContext.Provider>
    ),
  }).result.current

test('a closed form offers no reload for a refused save, and can still load', () => {
  expect(draw(false)).toEqual({ reload: load, retry: load })
  expect(draw(true)).toEqual({ reload: load, retry: undefined })
})
