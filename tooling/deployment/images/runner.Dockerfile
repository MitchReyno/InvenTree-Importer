# supply the matching pair of local image IDs or immutable release references
ARG APP_IMAGE
ARG PERSONAL_TOOLS_IMAGE
FROM ${APP_IMAGE} AS app
FROM ${PERSONAL_TOOLS_IMAGE} AS runner
COPY --from=app /app /app
COPY tooling/deployment/bridge/guest-egress.py /opt/guest-tools/guest-egress.py
COPY tooling/deployment/bridge/guest_destinations.py /opt/guest-tools/guest_destinations.py
WORKDIR /app/intake-server
CMD ["node","--import","tsx","src/agents/shared-vm/guest-main.ts"]
# The tool worker and its supervisor pass a turn's raw output record; tool-turn.sh reads this.
LABEL io.bench-intake.raw-output-handshake=1

# Explicitly selected only by the offline integration test.
FROM runner AS controlled-provider
COPY --chmod=0555 intake-server/tests/fixtures/session-agent.cjs /opt/fixture/provider.cjs
USER root
RUN { printf '#!/usr/bin/env node\n'; cat /opt/fixture/provider.cjs; } > /opt/fixture/provider && chmod 0555 /opt/fixture/provider
USER node
ENV INTAKE_CLAUDE_EXECUTABLE=/opt/fixture/provider INTAKE_CODEX_EXECUTABLE=/opt/fixture/provider
ENV ANTHROPIC_API_KEY=fixture-only OPENAI_API_KEY=fixture-only
# Each controlled target names itself, so a smoke mode refuses an image built for another.
LABEL bench.fixture-target=controlled-provider

FROM runner AS controlled-lifecycle
COPY intake-server/tests/fixtures/vm-lifecycle-worker.mjs /app/intake-server/src/agents/shared-vm/tool-worker.ts
LABEL bench.fixture-target=controlled-lifecycle
# Its fixture worker speaks the legacy sequence only.
LABEL io.bench-intake.raw-output-handshake=0

# Holds a turn's greeting peer before it greets, while the VM-side hold marker exists.
FROM controlled-lifecycle AS controlled-greeting
COPY --chmod=0555 intake-server/tests/fixtures/held-guest-main.sh /opt/fixture/held-guest-main.sh
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/fixture/held-guest-main.sh"]
LABEL bench.fixture-target=controlled-greeting

FROM runner AS personal
