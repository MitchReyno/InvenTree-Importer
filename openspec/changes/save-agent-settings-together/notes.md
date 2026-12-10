# Notes

## 2026-12-10T13:34+11:00 — Plan review: scope and bar

**Decision folded in before review.** On 2026-12-10, Mitch decided to use a Claude subscription token against Anthropic's `GET /v1/models`. It serves both as the token check and as the source of the shared VM's Claude subscription model list, in this change. He confirmed that a `claude setup-token` token gets the full list. His fallbacks apply only when Anthropic refuses OAuth on that endpoint: the list falls back to the CLI `initialize` read, and the check to a shape-only hold. Task 1 became a confirmation probe. #404 and #405 are now claimed fixed.

**Scope.** The plan artifacts: proposal, design, tasks, the three delta specs, and the BI-040 index entry. It covers:

- the page save, with validation and outcome states;
- held credentials and the ordered save with undo and resume;
- API keys in the guest;
- the Claude models-endpoint check and list, with their fallbacks;
- the readiness strip;
- the PR map.

**Non-goals.** These are settled decisions, not open for review:

- the approved S3 design;
- including API keys;
- the subscription-token terms decision;
- autosave on the other Settings pages.

Wording style is below the bar unless it makes a requirement ambiguous.

**Blocking bar.** A finding blocks when, if built as written, it leads to one of these:

- a user-visible wrong outcome in normal use;
- a secret leak;
- a credential or settings state the plan can't recover;
- a spec scenario that contradicts the design or the code it cites;
- a sync conflict;
- a task or PR map gap that leaves required behaviour unowned.

The plan is unmerged, so fixture and test detail warrants a lower bar.

**Checks run on the round 1 commit:**

| Check | Result |
| --- | --- |
| `openspec validate save-agent-settings-together --strict` | Passed |
| `pnpm openspec:overlap --change save-agent-settings-together` | Passed. It warns only that four active changes touch the same capabilities |
| `npx remark docs/PLANNED_FUNCTIONALITY.md openspec/changes/save-agent-settings-together --frail --no-stdout` | Passed |

No code tests apply.
