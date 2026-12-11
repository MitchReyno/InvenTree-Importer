"""Write `code=true|false`: whether a change selects any tests, by the same rules as ci_paths.

A change whose paths select no tests once comment-only files are set aside (docs, plans,
comment-only scripts) cannot deliver a fix, so it may not close an issue. An unavailable base
counts as code.
"""

import json
import os
from pathlib import Path

from ci_paths import (
    STATIC_INSTEAD_OF_TESTS,
    changed_files,
    comment_only_paths,
    select_checks,
)

# The checks that run tests.
TEST_CHECKS = (*STATIC_INSTEAD_OF_TESTS, "workflow_sync")


def changes_code(
    paths: list[str] | None, comment_only: frozenset[str] = frozenset()
) -> bool:
    """CI keeps some checks for comment-only files (the skill mirror check), so drop them first."""
    if paths is None:
        return True
    selected = select_checks([path for path in paths if path not in comment_only])
    return any(selected[name] for name in TEST_CHECKS)


def main() -> None:
    event = json.loads(
        Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8")
    )
    changes = changed_files(os.environ["GITHUB_EVENT_NAME"], event, Path.cwd())
    if changes is None:
        code = changes_code(None)
    else:
        code = changes_code(
            [change.path for change in changes],
            comment_only_paths(changes, Path.cwd()),
        )
    output = f"code={str(code).lower()}\n"
    print(output, end="")
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as target:
        target.write(output)


if __name__ == "__main__":
    main()
