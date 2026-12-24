import { renderHook } from '@testing-library/react'
import { expect, test } from 'vitest'
import { useAccessControl } from './AccessContext'

test('there is no access to control without sign-in', () => {
  expect(renderHook(useAccessControl).result.current).toBeNull()
})
