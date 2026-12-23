# check=skip=InvalidDefaultArgInFrom
# supply the matching pair of local image IDs or immutable release references
# neither has a default, so a build missing one fails
ARG APP_IMAGE
ARG PERSONAL_TOOLS_IMAGE
FROM ${APP_IMAGE} AS app

# Bundles the guest's entry points, so a turn starts from JavaScript rather than tsx.
FROM app AS guest-build
USER root
COPY intake-server/scripts/build-guest.cjs /app/intake-server/scripts/build-guest.cjs
RUN node scripts/build-guest.cjs

FROM ${PERSONAL_TOOLS_IMAGE} AS runner
COPY --from=app /app /app
COPY --from=guest-build /app/intake-server/dist/guest /app/intake-server/dist/guest
COPY tooling/deployment/bridge/guest-egress.py /opt/guest-tools/guest-egress.py
COPY tooling/deployment/bridge/guest_destinations.py /opt/guest-tools/guest_destinations.py
WORKDIR /app/intake-server
CMD ["node","--no-experimental-strip-types","--enable-source-maps","dist/guest/guest-main.mjs"]
# The tool worker and its supervisor pass a turn's raw output record; tool-turn.sh reads this.
LABEL io.bench-intake.raw-output-handshake=1

# Explicitly selected only by the offline integration test.
FROM runner AS controlled-provider
COPY --chmod=0555 intake-server/tests/fixtures/session-agent.cjs /opt/fixture/provider.cjs
USER root
# Every smoke lane has a tool worker, and no settings file can reach a turn before its lineage exists.
RUN { printf '#!/usr/bin/env node\nconst FORCED_TOOL_PROFILE = true\n'; cat /opt/fixture/provider.cjs; } > /opt/fixture/provider && chmod 0555 /opt/fixture/provider
USER node
ENV INTAKE_CLAUDE_EXECUTABLE=/opt/fixture/provider INTAKE_CODEX_EXECUTABLE=/opt/fixture/provider
# Smoke mounts inert keys through the same version paths as a personal runner.
# Each controlled target names itself, so a smoke mode refuses an image built for another.
LABEL bench.fixture-target=controlled-provider

# The lifecycle fixture worker, bundled beside the frames module it imports.
FROM guest-build AS lifecycle-build
COPY intake-server/tests/fixtures/vm-lifecycle-worker.mjs /app/intake-server/src/agents/shared-vm/vm-lifecycle-worker.mjs
RUN node scripts/build-guest.cjs --entry src/agents/shared-vm/vm-lifecycle-worker.mjs --name tool-worker --outdir dist/lifecycle

FROM runner AS controlled-lifecycle
COPY --from=lifecycle-build /app/intake-server/dist/lifecycle/tool-worker.mjs /app/intake-server/dist/lifecycle/tool-worker.mjs.map /app/intake-server/dist/guest/
LABEL bench.fixture-target=controlled-lifecycle
# Its fixture worker speaks the legacy sequence only.
LABEL io.bench-intake.raw-output-handshake=0

# Holds a turn's greeting peer before it greets, while the VM-side hold marker exists.
FROM controlled-lifecycle AS controlled-greeting
COPY --chmod=0555 intake-server/tests/fixtures/held-guest-main.sh /opt/fixture/held-guest-main.sh
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/fixture/held-guest-main.sh"]
LABEL bench.fixture-target=controlled-greeting

FROM runner AS personal
