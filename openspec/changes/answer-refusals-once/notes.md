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
- The browser treats `invalid_request` as saying nothing of an earlier send. No code newly shows through before a command's lookup: `invalid_id` and `idempotency_key_required` were already known on every route that raises them.
- No refusal's details hold more than its own route already published.
- Operator Review's routes had no integration test of their own. They have one now, and the gap entry is gone.

### Review round 1, on `44e42442`

An independent reviewer found no wrong answer in the code, two blocking findings and five smaller ones. All are fixed.

- **No test failed when the five `execution/` refusals went back to plain errors,** because tests matched the message. The unit tests now check the status and code. A policy test covers all nine throw sites, a Review route answers a real one, and the runner has a case for a source another run took.
- **A changed answer was missing from the design's table.** `deployment_binding_mismatch` was a plain error, so routes outside Review answered it as a logged 500. It is now a 409 with its name, unlogged. That is intended: it says this deployment isn't the one the run was approved for, and database guards make it practically unreachable.
- The guides said every other error is a logged 500, but a request that Fastify rejects keeps its 4xx. The policy test for handlers now also refuses a second handler in a module.

### Carried to task 2

From the last review of the plan:

- Log an absorbed fault once per run of failures, with `keyedFailureRun`. The lot claim and the page reads repeat.
- In the design, uploads and batch instructions do have text of their own for a few codes, and the catalogue lookup reads InvenTree first and then saves through Capture's command.
