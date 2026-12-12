'use strict'

// Instructions shown by the hook, the report and `pnpm impact help`. docs/impact-analysis.md is
// the full guide; keep the steps here in the same order as its "Steps" section.

const GUIDE = 'docs/impact-analysis.md'
const HOOK_ID = 'impact-analysis'
const MIN_SUMMARY_LENGTH = 40

const CHECKLIST = `## Before you acknowledge

For every file above:

1. Readers: open each importer, reference and naming site. Does it still get what it expects
   (names, arguments, return shapes, errors, timing)? Include retry, replay and recovery paths.
2. Siblings: search for code that should follow the same rule as the changed code, and decide
   whether it now does. Search; do not rely on memory.
3. Order: for moved or reordered code, what now runs before or after it?
4. State: where is any state the change touches set and cleared? Can either now happen in a
   different turn, request or retry?
5. Tests and docs: do the tests listed cover the new behaviour? Do the docs listed still
   describe the code?
6. Adversarial pass: try to break the change with the inputs, layouts, syntax and event orders
   it claims to handle. For code that makes several calls, also try events between those calls.
   Do this yourself. A subagent may do it only when Mitch has given permission for that pass.

Fix what you find, stage it and run \`pnpm impact report\` again. Then record the pass:

    pnpm impact ack --summary "<what you checked, what you found and what you fixed>" \\
      --adversarial "<what you tried to break, and what you found>"

Guide: ${GUIDE}`

const STEPS = `What to do:
  1. Stage everything this commit should contain, formatted, so the staged content is final.
     Formatting hooks that rewrite a file after you acknowledge it void that file's
     acknowledgement.
  2. Run \`pnpm impact report\`. For each file it lists the importers, the references to the
     names the change touches, the code, configuration and docs that name the file, the tests
     that reach it and the checks that own it.
  3. Work through the checklist for every file. A file with no surfaces still needs the judgment,
     including the adversarial pass; \`pnpm impact report\` says so and lists nothing to open.
     Fix what you find, re-stage, and run the report again.
  4. Run \`pnpm impact ack --summary "<what you checked, what you found and fixed>"
     --adversarial "<what you tried to break, and what you found>"\`.
     When every file has surfaces, the last report must cover them. A judgment-only commit
     needs no report.
  5. Commit again. Editing an acknowledged file afterwards voids its acknowledgement.

Whole check skipped: formatting-only edits that Prettier formats identically, and merge
results taken unchanged from the merged branch. The surface search is also skipped for test
files, docs and OpenSpec plans that nothing else names or reads; the judgment still applies.
Active spec deltas are read by the overlap check, so they get the search. \`pnpm impact status\`
shows how each staged file is classed.

Inside a package directory, run the commands as \`pnpm -w impact ...\`.
Guide: ${GUIDE}
Bypass: \`SKIP=${HOOK_ID} git commit ...\` is for people. An agent may use it only with
explicit permission for that commit.`

/** The hook's failure text. `uncovered` lists paths the acknowledgement does not cover. */
function gateFailure({ needed, exempt, uncovered, acknowledged }) {
  const lines = [`${HOOK_ID}: this commit needs an impact analysis pass before it can be made.`, '']
  if (!acknowledged) {
    lines.push('These staged files need one, and none is acknowledged:')
    needed.forEach((change) => lines.push(`  ${change.status} ${change.path}`))
  } else {
    lines.push('The acknowledgement does not cover these staged files:')
    uncovered.forEach((entry) => {
      const why =
        entry.why === 'changed since'
          ? 'changed since it was acknowledged'
          : 'not in the acknowledgement'
      lines.push(`  ${entry.path}: ${why}`)
    })
  }
  if (exempt.length > 0) {
    lines.push('', `${exempt.length} other staged file(s) are exempt.`)
  }
  lines.push('', STEPS)
  return lines.join('\n')
}

const USAGE = `Usage: pnpm impact <command>

  status                    How each staged file is classed, and what the acknowledgement covers.
  report [--full] [--depth N] [--json] [--base REF]
                            What each staged change can reach. --base REF reports the branch's
                            commits since REF instead of the staged changes (not recorded).
  ack --summary TEXT        Record that the judgment of the staged changes is done.
      --adversarial TEXT    What you tried to break, and what you found. Required.
      --summary-file PATH   Read the summary from a file instead of --summary.
  importers PATH [--depth N]
                            Files that import PATH, by distance.
  refs NAME                 Every whole-word use of NAME in tracked files.
  gate                      The pre-commit check (run by the ${HOOK_ID} hook).
  help                      This text and the steps.`

const HELP = `${USAGE}

${STEPS}`

module.exports = { CHECKLIST, GUIDE, HELP, HOOK_ID, MIN_SUMMARY_LENGTH, USAGE, gateFailure }
