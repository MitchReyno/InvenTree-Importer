# Implementation notes

## Task 1: answer every refusal in one place

### The inventory, again

On `ba5c8ef4` there are still ten route modules with seven handlers, and four classes. The five `execution/` codes have nine throw sites. Three places read them: Review's handler, `runner.service.ts` and `record-files-apply.service.ts`.

### Departures

- **`readModelError` is gone.** The design kept it as a call to `answerRefusals`. Its four callers now call `answerRefusals` themselves, which reads the same and leaves one name.
- **`safeCodes` is now `DAMAGED_CODES`,** since damage is all it still names. Task 2 removes it.
- **One table replaces ten characterization tests.** `api/server.refusals.integration.test.ts` raises nine refusals on one route of each module and compares the whole body. On the old handlers, every refusal a module already knew matched. The rest failed as the design says: `invalid_request` where a class was unknown, and 500 for `payload_conflict`.
- **A refusal's details now travel with it.** A handler used to drop `fields`, `questions`, `companies` or `step_id` from another module's refusal. `ErrorDto` already allows them on any route.
- **A 503 refusal on an unfamiliar route was a logged 500,** because the root handler trusts only a 4xx. It is now answered 503, as on the routes that knew it.

### Impact check before the first review

- Every reader of the five codes, of the four classes and of `error.message` in `execution/`, `review/` and `workers/` was opened. Only the two named in the design compared a moved code, and both now compare `error.code`.
- The browser treats `invalid_request` as saying nothing of an earlier send. The codes that now show through before a command's lookup are `invalid_id` and `idempotency_key_required`. A resend carries the same ID and key, so its first send was refused too.
- No refusal's details hold more than its own route already published.
- Operator Review's routes had no integration test of their own. They have one now, and the gap entry is gone.

### Carried to task 2

From the last review of the plan:

- Log an absorbed fault once per run of failures, with `keyedFailureRun`. The lot claim and the page reads repeat.
- In the design, uploads and batch instructions do have text of their own for a few codes, and the catalogue lookup reads InvenTree first and then saves through Capture's command.
