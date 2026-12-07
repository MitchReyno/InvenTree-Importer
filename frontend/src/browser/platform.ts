/** The parts of `navigator` that name the platform; `userAgentData` is Chromium-only. */
export type PlatformNavigator = {
  userAgent: string
  userAgentData?: { platform?: string }
}

/**
 * Whether the browser runs on Android: the platform Chromium reports when it gives one, otherwise
 * the user agent. An overridden user agent may come with an empty reported platform.
 */
export function isAndroid(browser: PlatformNavigator): boolean {
  const reported = browser.userAgentData?.platform
  if (reported) {
    return reported === 'Android'
  }

  return /Android/i.test(browser.userAgent)
}
