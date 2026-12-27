# Shared VM credentials

**Purpose** — Configure provider accounts for a personal installation with a trusted shared guest.

**Include** — Subscription sign-in, credential checks, model discovery and guest commands. Use authorised accounts only and keep tokens out of logs.

**Exclude** — Start with [relay setup](dispatch.md) for transport and [packaging](README.md) for host requirements.

## Personal Claude subscription

Use the final `personal` runner image for this deployment. Run the unmodified `claude setup-token` locally and keep its result private.
Settings › Agents accepts it for your own Claude Code subscription. [Claude Code authentication](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token)

After pairing, provision the guest services. The scripts publish no port: the credential process serves only Unix sockets that the subscription relay carries to the paired coordinator.

```sh
tooling/deployment/bridge/personal-claude.sh "$vm" "$guest_directory" "$personal_image"
```

For `pnpm dev`, set `INTAKE_RUN_AGENTS_IN_VM=true` and `INTAKE_USE_MOCK_AI_AGENTS=false` with the coordinator pair and port; the VM switch with scripted agents is refused (see [choosing what the app runs](../../docs/development.md#choosing-what-the-app-runs)).
The Settings › Agents dialogs send credential commands to the intake API, which passes them to the guest through the subscription relay, so no tunnel, proxy route or management key is needed.
Keep the guest credential directory outside backups and image builds. An `operator` directory or host key file left by an earlier setup is no longer read; `operator-key.sh` stays only for an older guest image.

Rerunning a provider script replaces only that provider's containers, for example to move to a new runner image. It refuses with `vm_guest_service_conflict` when a container of the same name mounts another installation's directories, and removes nothing.
The credential store and egress directories stay, so sign-ins are kept.

With the [subscription relay](dispatch.md#shared-vm-sessions-with-native-tools) running, choose **Subscription token…** on the Claude card in **Settings › Agents**, enter the setup token and choose **Check token**.
The dialog checks the token's shape first, then the VM checks it with Anthropic and holds it unsaved. **Use this token** adds it to the page's changes, and **Save changes** puts it in use.
The card shows configuration status only. **Remove token**, in the same dialog, is also applied by Save, which refuses it while Claude is on with Subscription.
Removing the credential blocks future launches. An already running provider process retains its environment until exit.

First install the browser policy and guest memory, as [native tools](dispatch.md#shared-vm-sessions-with-native-tools) describes. Then start a dedicated subscription relay. The optional final argument is the coordinator container name when the coordinator runs in host Docker.

```sh
INTAKE_VM_CLAUDE_SUBSCRIPTION=1 \
  node tooling/deployment/bridge/relay.mjs \
  "$vm" "$INTAKE_VM_PORT" "$guest_directory" "$personal_image"
```

Choose **Claude**, **Subscription**, and a model in the existing defaults form, then start a new Processing session. Each turn gets its own egress sidecar.
The guest egress service that the script starts carries credential checks and model lists. It accepts CONNECT to `api.anthropic.com:443` over a guest Unix socket and pins each outgoing connection to a resolved public IPv4 address.
Tool turns never mount this socket.

## Sign in with ChatGPT

Run `personal-codex.sh` in an installation paired with `pair.sh`. Like the Claude script, it publishes no port.

```sh
tooling/deployment/bridge/personal-codex.sh "$vm" "$guest_directory" "$personal_image"
```

With the [Codex subscription relay](dispatch.md#shared-vm-sessions-with-native-tools) running, choose **Sign in to ChatGPT…** on the Codex card.
Enter the displayed code at OpenAI's verification page and approve it. Before starting, enable device code sign-in for Codex in [ChatGPT Security Settings](https://chatgpt.com/#settings/Security) or ask the workspace administrator to enable it.
If you enabled the setting after a code was shown, choose **Cancel sign-in** and then **Get a new code**. Once the guest confirms a ChatGPT account the dialog offers **Use this sign-in**, which adds the sign-in to the page's changes; **Save changes** puts it in use.
Closing the dialog earlier makes one final check, releases a sign-in that check finds completed, and cancels a login still pending.
**Sign out**, on the card, is applied by Save too. [Codex app-server authentication](https://developers.openai.com/codex/app-server#authentication)

First install the browser policy and guest memory, as [native tools](dispatch.md#shared-vm-sessions-with-native-tools) describes. Then start a dedicated Codex subscription relay alongside any other relays. The guest’s persistent `codex-versions` directory holds sign-ins, including one in progress, and saved keys. `codex-threads` holds session data. `codex-state` holds a sign-in left by an older release or rebuilt by a rollback.
Keep all three private and exclude them from backups. The subscription container receives a provider-specific HTTPS proxy that accepts `auth.openai.com` and `chatgpt.com` on port 443.

```sh
INTAKE_VM_CODEX_SUBSCRIPTION=1 \
  node tooling/deployment/bridge/relay.mjs \
  "$vm" "$INTAKE_VM_PORT" "$guest_directory" "$personal_image"
```

Choose **Codex** and **Subscription** in the default settings form before starting a new Processing session. The opt-in process test uses `INTAKE_TEST_LIVE_CODEX=chatgpt-subscription` and requires the paired guest and a disposable PostgreSQL instance.

## Provider status

The intake server reads each provider's sign-in status at `GET /api/v1/agents/provider-status`: whether a Claude setup token is saved (with its save time, when this image recorded one), and whether Codex is signed in or signed out, each with the time it was checked.
Codex's sign-in is checked in the background, because one check takes longer than the read may wait: a read reports the last check, when it ran and whether a newer one is running, and "checking" until the first one finishes.
A read starts a new check when there is no result or the last check ended over a minute ago; **Check again** starts one unless a check is already running or the last one started under 5 seconds ago.
No check starts within 5 seconds of the previous one's start, except the first after a sign-in change. Update the intake server (API and session worker) and the frontend together, from one build, and then refresh the runner image: a credential service from an image built for an earlier status protocol reads as outdated, never signed out, until it is refreshed.
Settings › Agents shows it on the provider cards, read when the page opens, after a sign-in change and on **Check again**.
A provider whose status can't be read is unknown with the reason, never signed out: this profile has no agent VM, the session worker didn't answer, the VM isn't connected, the credential service is missing or older than the status read, it is busy with a sign-in change, it didn't answer in time, or Codex's first check hasn't finished.
When a provider's latest session used the subscription and the provider refused its sign-in, the answer also names that session.

The read never changes sign-in state: it opens the Claude store read-only, and reads the Codex account without a refresh or any sign-in action (the Codex app-server may still write its own caches and logs, as it does for every turn).
Each credential process serves it on a private socket inside its own container, published nowhere. The subscription relay for each provider carries one status connection from that socket to the coordinator, with `docker exec`, and the credential process authenticates it with the guest pairing identity, so only the paired coordinator can ask.
The provider scripts therefore mount the guest pairing directory read-only into the two management containers. The API asks the session worker through the database and waits at most 2 seconds.

A runner image that changes the guest needs the image refreshed, and the provider scripts run again so the management containers restart on it with the pairing mount.
Managed `pnpm dev` rebuilds the image and reprovisions the containers; with `INTAKE_VM_MANAGED=false` it only warns that the image is stale, so run `pnpm vm:setup`.
For another installation, follow the [version-switch order](release.md#guest-bundles-and-matched-versions): drain and stop the relays first, then load the new image and rerun `personal-claude.sh` and `personal-codex.sh`, then start the relays from the matching checkout.
Until then, an image older than the status read reads as unknown (`guest_outdated` or `service_unavailable`), and one without the paired command endpoint refuses credential changes (`credential_guest_outdated`).
An image that has both keeps answering, but its management containers from before the browser-facing listener was removed keep serving that listener inside the guest until they are replaced.
Their mounts changed, so managed `pnpm dev` and `pnpm vm:setup` replace them; another installation reruns both provider scripts.

An attempt sealed with an effort (the agent settings save one per step and per provider) needs a runner image from a build with migration `0042`: an older guest refuses its manifest, and the turn fails before the CLI starts.
Apply the migration and refresh the API and coordinator roles' grants before starting the new build's API and session worker.
Attempts on Default carry no effort and run on either image.

Likewise, an attempt sealed with a step's instructions (saved in Settings › Agents for Examine, Research or Images) needs a runner image from a build with migration `0045`: an older guest refuses its manifest, and the turn fails before the CLI starts.
Apply the migration and refresh the API role's grants before starting the new build's API and session worker, and refresh the runner image.
Attempts of a step without instructions run on either image.

Migration `0068` adds `agent_session_raw_output`, where the session worker keeps each turn's raw output. Reads stop showing a record 14 days after capture, and an hourly sweep deletes it after that.
Apply it, then refresh the coordinator and API roles' grants the way they were provisioned, before starting the new build's API and session worker: the coordinator stores and sweeps records, and the API role reads them for the Raw output dialog, which says raw output is unavailable right now without its grant.
The coordinator role's grants also set that role's two parameter-logging limits to `0`, which needs a superuser; a provisioner without that right still grants the rest and logs `raw_output_parameter_logging_unset`.
If its startup check finds a stored value could be logged (either limit isn't `0` for that role or its database, `auto_explain` or pgAudit is loaded, or an encoding isn't UTF-8), the worker logs `raw_output_logging_unsafe` at start and stores no raw output, though it still sweeps old records while its raw output connection stays open.

When the earlier verify-only Apply runner and the stage writer share database roles, budget eight connections for their runner role and eight for their Apply role.
With the session worker on the same scheduler role, allow twenty scheduler connections for the three processes, including SDK listeners and startup probes.

The session worker opens one connection more than builds before raw output was kept, for raw output's store and sweep, and holds every connection open from startup rather than only while busy: the coordinator role's four for turns and one for raw output, the writer role's four when `INTAKE_AGENT_WRITER_DATABASE_URL` is set, and the scheduler's four (three system, one client).
That is thirteen held at all times, or nine without the writer. Size the server's `max_connections`, net of its reserved slots, and any `CONNECTION LIMIT` on the database for those plus the API's and every other client's: the startup check counts only the room left when the worker starts, not connections the API opens later.
Before starting it, raise the coordinator role's connection limit to at least five (`ALTER ROLE … CONNECTION LIMIT 5`); leave a higher or unlimited one as it is.
A worker whose role, database or server has no room for that connection logs `raw_output_connection_unavailable` at start and runs no raw output work until it restarts with room; its turns are unaffected.
A worker that loses that connection while running, for example to an idle disconnect, logs `raw_output_disabled` and stops storing and sweeping until it restarts.
Reads still hide records past 14 days, but their rows stay in the database until a restarted worker's sweep deletes them, so restart the session worker after that event.
Archives keep the table without its rows.

Migration `0088` drops five unused tables and the lane's `attempt_id` column, whose grants go with them.
Apply it, then refresh the API, coordinator and agent writer roles' grants the way they were provisioned, before starting the new build. Start, Cancel and Start fresh lock the actor's `processing_lane` row, which now needs `UPDATE(actor_id)` on the API role; the other two lose their access to it.

Migration `0076` adds a trigger on `ui_event` that notifies `bench_ui_event` once per committed transaction that appends events; it needs no grant refresh.
The API's Match sweep listens on it from a pool of its own (`application_name` `intake-match-sweep`), so the API opens two more connections than before: eight in all.
The provisioned `intake_api` role has no connection limit; if yours has one, raise it to at least 8 before starting this build (`ALTER ROLE … CONNECTION LIMIT 8`).
Without room, the role refuses some of the API's connections: a refused listener logs `match_listen_failed` and the sweep polls each second, as earlier builds did, while a refused pass logs `match_scan_failed` and is retried a second later.

Migration `0099` adds `agent_session.crashed_turns`, which the coordinator's runner role updates in every full settlement.
Apply it, then refresh the coordinator role's grants the way they were provisioned, before starting the new build's session worker: without the grant, those settlements are refused and their slots stay held.

Migration `0049` adds `agent_session.startup_timeouts`, which the coordinator's runner role updates in every turn's settlement.
Apply it, then refresh the coordinator role's grants the way they were provisioned, before starting the new build's session worker: without the grant, every settlement is refused and its slot stays held.
Deploy the relays, the coordinator and the runner image from the same build, since the relays' lane offers need this coordinator.

## Model lists from the guest

The session worker reads each signed-in provider's model list in the guest, without a turn, and serves it at `GET /api/v1/agents/models`.
The read is served on a private catalogue socket, and the subscription relay carries two connections for it beside the status one, so a read of several seconds holds neither a status read nor the worker's sign-in check.

- **Claude:** a third container, `bench-claude-catalog`, reads Anthropic's `GET /v1/models` with the token version the request names, as a Bearer credential, and starts no CLI.
  Like a turn container it has no network, only the Anthropic-only egress socket, which its `fetch` reaches through `NODE_USE_ENV_PROXY`; it mounts the token versions and the egress directory read-only, with the pairing identity.
  A refused token (every 401 or 403) reads as signed out. Apply migration `0047` before starting the API and session worker from a build that records it, and reload open app tabs afterwards, since an older page refuses a catalogue answer with the new state.
- **Codex:** the management container runs app-server `model/list` under the shared account lock turns take, through its Codex egress, as its account checks do.

Neither read sends a user message or starts a paid turn. For an API key the request names its provider and key version.
Claude uses the same endpoint with the key and writes only the last check result under `claude-versions/key/checks`. Codex marks its built-in list with the IDs returned by OpenAI.
A missing version reads as signed out. Checking a key only holds it. See [credential handling](../../intake-server/src/agents/credentials.md) before changing how held credentials are saved.

## API-key relays

For standalone key turns run a separate relay with `INTAKE_VM_API_KEY_PROVIDER=claude` or `INTAKE_VM_API_KEY_PROVIDER=codex`, and neither subscription flag.
See [native tools](dispatch.md#shared-vm-sessions-with-native-tools) for the rest of the setup. Keep subscription relays for the management connections. Only the isolated provider worker mounts the named key version read-only.
Each provider’s key route keeps separate session directories for its tool worker and paired supervisor. These directories persist across key rotations.
The supervisor keeps its journal and removal receipt together. No subscription lane mounts a key session directory.

A key turn with a mounted version has a private egress sidecar. Probes and missing-key greetings use local state and skip that sidecar.
Only a Codex key policy on a matching lane or the private Codex management socket permits the OpenAI API host. The two Codex methods keep separate thread homes, each shared across credential rotations.

## Credential commands from the guest

Each subscription relay also carries one connection for its credential process's command socket (`/tmp/bench-status/command.sock`), beside the status and catalogue ones.
The intake API's credential routes reach the guest through it. A guest image older than the coordinator greets its command, catalogue and status connections with version 1 of their protocols; the coordinator refuses each, and the API reports `credential_guest_outdated` until it is replaced.
Deploy the relays, the coordinator and the runner image from the same build.

Refresh the runner image and rerun both provider scripts after updating the intake server; managed `pnpm dev` does both.
Until then a provider's read fails as `guest_outdated` (an older image) or `unavailable` (containers not yet restarted on the new one), and Settings shows the last stored or built-in list.
