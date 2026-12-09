"""Decide whether a file's change touches only comments. Anything uncertain is a code change.

Scripts are parsed and printed without comments by the pinned TypeScript compiler, which
CI_TYPESCRIPT names; without it, or without Node, every script change counts as code.
"""

import ast
from dataclasses import dataclass
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import tokenize


PYTHON_SUFFIXES = {".py"}
# Never .tsx or .jsx: JSX text can contain `//` that is not a comment.
TYPESCRIPT_SUFFIXES = {".ts", ".mts", ".cts"}
JAVASCRIPT_SUFFIXES = {".js", ".mjs", ".cjs"}
MODULE_SUFFIXES = {".mjs", ".mts"}
COMMONJS_SUFFIXES = {".cjs", ".cts"}
# CI definitions, immutable migrations and inputs that code generation may read comments from.
NEVER_EXEMPT_ROOTS = (
    ".github/",
    "intake-server/migrations/",
    "contracts/",
    "tooling/openapi-generator/",
)
MAX_COMPARED_BYTES = 2 * 1024 * 1024
NODE_TIMEOUT_SECONDS = 300
STRIP_COMMENTS = Path(__file__).with_name("strip_comments.cjs")

# Comments that tools act on, in any case. A file mentioning one anywhere gets no exemption.
# Scripts are also refused for any directive the compiler itself parses.
SCRIPT_PRAGMA = re.compile(
    r"@(?:vitest|jest)-environment|__PURE__|__NO_SIDE_EFFECTS__|@vite-ignore|webpack(?:Chunk|Mode|Prefetch|Preload|Ignore|Exports|Include|Exclude|FetchPriority)"
    r"|sourceMappingURL|sourceURL|istanbul|c8 ignore|v8 ignore|@ts-|eslint-(?:disable|enable|env)"
    r"|/\*\s*globals?\s|<reference|prettier-ignore|@jsx",
    re.IGNORECASE,
)
PYTHON_PRAGMA = re.compile(
    r"#\s*(?:type:|pragma|noqa|fmt:|ruff:|pyright:|mypy:|isort:|pylint:)", re.IGNORECASE
)
PEP_263_CODING = re.compile(rb"^[ \t\f]*#.*?coding[:=]")


@dataclass(frozen=True)
class FileVersions:
    path: str
    before: bytes
    after: bytes
    # Whether a .js or .ts file is an ES module by its package's "type".
    module: bool = False


def may_be_comment_only(path: str) -> bool:
    """Only paths the classifier understands, outside roots that must always run their consumers."""
    if path.startswith(NEVER_EXEMPT_ROOTS):
        return False
    return _suffix(path) in PYTHON_SUFFIXES | TYPESCRIPT_SUFFIXES | JAVASCRIPT_SUFFIXES


def package_is_module(path: str, root: Path) -> bool:
    """The nearest package.json's "type", read from the checked-out head."""
    for directory in PurePosixPath(path).parents:
        manifest = root / directory / "package.json"
        if manifest.is_file():
            try:
                return (
                    json.loads(manifest.read_text(encoding="utf-8")).get("type")
                    == "module"
                )
            except (OSError, ValueError, AttributeError):
                return False
    return False


def is_comment_only_change(
    path: str, before: bytes, after: bytes, module: bool = False
) -> bool:
    return bool(comment_only_files([FileVersions(path, before, after, module)]))


def comment_only_files(files: list[FileVersions]) -> frozenset[str]:
    candidates = [file for file in files if _passes_text_checks(file)]
    python = [file for file in candidates if _suffix(file.path) in PYTHON_SUFFIXES]
    scripts = [file for file in candidates if file not in python]
    exempt = {file.path for file in python if _python_comment_only(file)}
    exempt.update(_scripts_comment_only(scripts))
    return frozenset(exempt)


def _suffix(path: str) -> str:
    return PurePosixPath(path).suffix.lower()


def _passes_text_checks(file: FileVersions) -> bool:
    """Checks shared by every language, before any parser runs."""
    before, after = file.before, file.after
    if not may_be_comment_only(file.path) or before == after:
        return False
    if max(len(before), len(after)) > MAX_COMPARED_BYTES:
        return False
    if b"\0" in before or b"\0" in after:
        return False
    # Exact bytes and terminator: a shebang's line ending decides how it launches.
    if _first_line(before) != _first_line(after):
        return False
    try:
        texts = (before.decode("utf-8"), after.decode("utf-8"))
    except UnicodeDecodeError:
        return False
    pragma = PYTHON_PRAGMA if _suffix(file.path) in PYTHON_SUFFIXES else SCRIPT_PRAGMA
    return not any(pragma.search(text) for text in texts)


def _first_line(source: bytes) -> bytes:
    end = source.find(b"\n")
    return source if end < 0 else source[: end + 1]


# Python


def _python_comment_only(file: FileVersions) -> bool:
    if _coding_lines(file.before) != _coding_lines(file.after):
        return False
    old = _python_structure(file.before)
    return old is not None and old == _python_structure(file.after)


def _coding_lines(source: bytes) -> list[bytes]:
    return [line for line in source.splitlines()[:2] if PEP_263_CODING.match(line)]


def _python_structure(source: bytes) -> tuple[list, str] | None:
    """Significant tokens and the AST; None when either cannot be read.

    The AST catches what tokens miss, such as the text of an `f"{x=}"` debug expression.
    """
    tokens = []
    try:
        for token in tokenize.tokenize(io.BytesIO(source).readline):
            if token.type not in (tokenize.COMMENT, tokenize.NL):
                tokens.append((token.type, token.string))
        tree = ast.dump(ast.parse(source), include_attributes=False)
    except (
        tokenize.TokenError,
        SyntaxError,
        UnicodeDecodeError,
        LookupError,
        ValueError,
    ):
        return None
    return tokens, tree


# JavaScript and TypeScript


def _scripts_comment_only(files: list[FileVersions]) -> set[str]:
    typescript = os.environ.get("CI_TYPESCRIPT")
    if not files or not typescript:
        return set()
    request = [
        {
            "kind": "ts" if _suffix(file.path) in TYPESCRIPT_SUFFIXES else "js",
            "module": _is_module(file),
            "before": file.before.decode("utf-8"),
            "after": file.after.decode("utf-8"),
        }
        for file in files
    ]
    try:
        result = subprocess.run(
            ["node", str(STRIP_COMMENTS)],
            input=json.dumps(request).encode("utf-8"),
            env=os.environ | {"CI_TYPESCRIPT": typescript},
            check=True,
            capture_output=True,
            timeout=NODE_TIMEOUT_SECONDS,
        )
        answers = json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError):
        print("::warning::TypeScript comparison unavailable; treating scripts as code")
        return set()
    if not isinstance(answers, list) or len(answers) != len(files):
        return set()
    return {
        file.path for file, answer in zip(files, answers, strict=True) if answer is True
    }


def _is_module(file: FileVersions) -> bool:
    suffix = _suffix(file.path)
    if suffix in MODULE_SUFFIXES:
        return True
    if suffix in COMMONJS_SUFFIXES:
        return False
    return file.module
