import { expect, test } from 'vitest'

import { isAndroid } from './platform'

const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const IOS_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
const MAC_CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

test('the reported platform decides when the browser gives one', () => {
  expect(isAndroid({ userAgent: MAC_CHROME, userAgentData: { platform: 'Android' } })).toBe(true)
  expect(isAndroid({ userAgent: ANDROID_CHROME, userAgentData: { platform: 'macOS' } })).toBe(false)
})

test('the user agent decides when no platform is reported', () => {
  expect(isAndroid({ userAgent: ANDROID_CHROME })).toBe(true)
  expect(isAndroid({ userAgent: ANDROID_CHROME, userAgentData: { platform: '' } })).toBe(true)
  expect(isAndroid({ userAgent: IOS_SAFARI })).toBe(false)
  expect(isAndroid({ userAgent: MAC_CHROME })).toBe(false)
})
