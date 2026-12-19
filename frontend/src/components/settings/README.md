# Saving agent settings

**Purpose** — Maintain a single editable page while provider status and model choices refresh.

**Include** — Draft ownership, temporary credential holds, revision checks, conflict recovery and safe disposal.

**Exclude** — Read the [credential protocol](../../../../intake-server/src/agents/credentials.md) for server lifetimes and [frontend architecture](../../../ARCHITECTURE.md) for navigation.

Keep saved settings, draft selections and observations separate. Refreshing status, model availability or readiness must not silently change a draft or select another authentication method. An unavailable status is different from a rejected credential.

A credential check or device sign-in prepares a hold. Keep sensitive values inside the open dialog. Never copy keys, tokens or codes into retained page state, URLs, logs or debug output. Discard and replacement must retire unused holds. An expired hold needs another check.
Use the revision loaded with the page and save the settings and selected holds together. Preserve pending request identity across an uncertain acknowledgement. A definitive conflict requires deliberate reconciliation. Discard cannot undo an already committed save.
On [history replacement](../../lifecycle/README.md), retire dialogs with their scope. Never send old cleanup requests through a replacement client.

Exercise page saves, draft stability during refresh, rejected and uncertain results, and late sign-in completion after dismissal. Changing defaults leaves queued attempts bound to their sealed selection.
