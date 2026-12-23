# Live native session qualification

**Purpose** — Qualify real provider sessions with an isolated development app.

**Include** — Prerequisites, scripted operator actions, evidence handling and disclosure limits. Obtain explicit approval before starting billable sessions and use only authorised data.

**Exclude** — For local contract checks with fake credentials, use the [offline probes](../native-session-probe/README.md).

`driver.ts` runs one scripted operator flow per provider against an isolated development app and writes evidence outside the repository.
It sends real provider requests on the operator's subscription, so run it only with explicit authorization for live provider use.
It never starts an inventory stage or approves anything, and the development app uses the fake inventory target.

`chat.ts` decides whether a chat was handled. A reply counts when it names the chat. A question or status counts only when the same session posts it after reading the chat and it takes up two of the chat's words that the session had not used before the chat.
A shared number or single word, or any match without an observed read time, is reported as unverified and needs a reviewer's confirmation.
Matched terms are listed so a reviewer can confirm them. Observations, proposals and lots never count. `tests/agents/qualification-chat.test.ts` covers both a missed question and unrelated activity.

## Running it

The driver is TypeScript run with `tsx`, unlike the `.cjs` utilities the code guidelines prefer: it uses the typed contract clients, which validate every request and response but cannot load under Node's strip-only type support.

Use clean shells without inherited inventory or provider overrides. Choose a free port and a new private state directory outside the checkout. Set `INTAKE_APP_STATE` to that same absolute path in both terminals.
From the repository root, start the app in the first terminal:

```sh
INTAKE_ENV_FILE='' INTAKE_USE_MOCK_INVENTREE=true INTAKE_USE_MOCK_AI_AGENTS=false \
  INTAKE_DEV_PORT=4331 INTAKE_APP_STATE="${INTAKE_APP_STATE:?set a private state path}" pnpm dev
```

For Codex, sign in from the root of the same checkout with `INTAKE_ENV_FILE='' INTAKE_USE_MOCK_INVENTREE=true INTAKE_APP_STATE="${INTAKE_APP_STATE:?}" pnpm codex:login`.
Claude uses the host CLI login. For a Claude run, set `MODEL_ID` to an available subscription model and `EVIDENCE_DIR` to a private directory outside the checkout. Run from `intake-server/` in the second terminal:

```sh
pnpm exec tsx scripts/native-session-qualification/driver.ts --origin http://127.0.0.1:4331 \
  --provider claude --model "${MODEL_ID:?}" --state "${INTAKE_APP_STATE:?}" --out "${EVIDENCE_DIR:?}"
```

Run providers one at a time, since agent settings are shared. For a dry run of the driver itself, point `INTAKE_CLAUDE_EXECUTABLE` at an executable copy of `tests/fixtures/session-agent.cjs` and pass `--timeout-scale 0.1`; that run makes no provider requests.

## The flow and what it records

1. Saves the subscription model, creates a batch and uploads two synthetic label-card photos.
2. Chats with the Examine lead while it runs.
3. Chats with one running per-lot session and cancels another.
4. After everything settles, uploads a "Reel back" photo: the lead should resume, and lot sessions may cite the new version.
5. Chats with a finished per-lot session.
6. Replaces the cancelled session under an unknown model name and reads the retained failure details.

`<provider>-results.json` summarizes jobs, questions, chat outcomes with the observed read time, status cadence per turn, citations of the new photo, resume observations, the cancellation outcome before replacement, failure details and the tools named in this batch's provider transcripts (Claude project transcripts, or Codex rollouts of this batch's conversations).
Timelines and the event log sit beside it. Transcripts and rollouts can contain prompts and evidence text: review them, and attach only redacted summaries to the PR.
Never commit evidence.
