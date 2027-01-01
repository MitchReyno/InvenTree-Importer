// Types for run-test-files.cjs, so a qualification check can read the launcher's result lines.

declare namespace launcher {
  interface FileResult {
    ok: boolean
    file: string
    runner: string
    passed: number
    failed: number
    skipped: number
  }

  function parseResultLines(output: string): FileResult[]
}

export = launcher
