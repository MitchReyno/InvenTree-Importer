"""Whether this run may skip its heavy jobs because its pull request is a draft.

An event keeps the draft state from when it happened, and a rerun reuses the event. So `select`
skips only when the event says draft and GitHub still does. `confirm` ends a run that skipped: it
fails once the pull request is ready, since a rerun of some jobs keeps the earlier selection.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
import sys
import time

READ_ATTEMPTS = 3
READ_SECONDS = 20
RETRY_SECONDS = 2


def live_draft(repository: str, number: int) -> bool | None:
    """The pull request's draft state now, or None when it cannot be read."""
    command = ["gh", "api", f"repos/{repository}/pulls/{number}", "--jq", ".draft"]
    for attempt in range(READ_ATTEMPTS):
        if attempt:
            time.sleep(RETRY_SECONDS)
        try:
            reply = subprocess.run(
                command,
                check=True,
                capture_output=True,
                text=True,
                timeout=READ_SECONDS,
            ).stdout.strip()
        except (OSError, subprocess.SubprocessError) as error:
            cause = getattr(error, "stderr", None) or ""
            print(f"Could not read the pull request: {error} {cause}".rstrip())
            continue
        if reply in ("true", "false"):
            return reply == "true"
        print("The pull request's reply has no draft state")
    return None


def select(event: dict, repository: str) -> bool:
    """Whether to skip the heavy jobs. A failed read runs them."""
    pull_request = event.get("pull_request") or {}
    if pull_request.get("draft") is not True:
        return False
    draft = live_draft(repository, pull_request["number"])
    if draft is None:
        print("::warning::Draft state unavailable; running the heavy jobs")
    return draft is True


def confirm(event: dict, repository: str) -> bool:
    """Whether the pull request of a run that skipped its heavy jobs is still a draft."""
    if live_draft(repository, event["pull_request"]["number"]) is True:
        return True
    print(
        "::error::This run skipped the heavy jobs, and the pull request is not known to be a "
        "draft now. Use the newer run, or Re-run all jobs on this one."
    )
    return False


def main(argv: list[str]) -> int:
    event = json.loads(
        Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8")
    )
    repository = os.environ["GITHUB_REPOSITORY"]
    if argv == ["confirm"]:
        return 0 if confirm(event, repository) else 1
    if argv != ["select"]:
        raise SystemExit("Usage: draft_state.py select|confirm")
    draft = select(event, repository)
    print(f"Skip the heavy jobs for a draft: {draft}")
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
        output.write(f"draft={'true' if draft else 'false'}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
