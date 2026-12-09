"""Decide whether a file's change touches only comments. Anything uncertain is a code change."""

import io
from pathlib import PurePosixPath
import re
import tokenize


PYTHON_SUFFIXES = {".py"}
# Never .tsx or .jsx: JSX text can contain `//` that is not a comment.
SCRIPT_SUFFIXES = {".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"}
# CI definitions, immutable migrations and inputs that code generation may read comments from.
NEVER_EXEMPT_ROOTS = (
    ".github/",
    "intake-server/migrations/",
    "contracts/",
    "tooling/openapi-generator/",
)
MAX_COMPARED_BYTES = 2 * 1024 * 1024

# Comments that tools act on and that lint, typecheck or formatting might not cover.
SCRIPT_PRAGMA = re.compile(
    r"@(?:vitest|jest)-environment|__PURE__|__NO_SIDE_EFFECTS__|@vite-ignore|webpack[A-Z]"
    r"|sourceMappingURL|istanbul|c8 ignore|v8 ignore|@ts-|eslint|<reference|prettier-ignore"
)
PYTHON_PRAGMA = re.compile(
    r"#\s*(?:type:|pragma|noqa|fmt:|ruff:|pyright:|mypy:|isort:|pylint:)"
)
PEP_263_CODING = re.compile(rb"^[ \t\f]*#.*?coding[:=]")


def may_be_comment_only(path: str) -> bool:
    """Only paths the classifier understands, outside roots that must always run their consumers."""
    if path.startswith(NEVER_EXEMPT_ROOTS):
        return False
    suffix = PurePosixPath(path).suffix.lower()
    return suffix in PYTHON_SUFFIXES or suffix in SCRIPT_SUFFIXES


def is_comment_only_change(path: str, before: bytes, after: bytes) -> bool:
    if not may_be_comment_only(path) or before == after:
        return False
    if max(len(before), len(after)) > MAX_COMPARED_BYTES:
        return False
    if b"\0" in before or b"\0" in after:
        return False
    if PurePosixPath(path).suffix.lower() in PYTHON_SUFFIXES:
        return _python_comment_only(before, after)
    return _script_comment_only(before, after)


# Python


def _python_comment_only(before: bytes, after: bytes) -> bool:
    if _python_header(before) != _python_header(after):
        return False
    old = _python_tokens(before)
    new = _python_tokens(after)
    return old is not None and new is not None and old == new


def _python_header(source: bytes) -> tuple[bytes | None, list[bytes]]:
    """The shebang line and any PEP 263 coding line in lines 1-2."""
    lines = source.splitlines()[:2]
    shebang = lines[0] if lines and lines[0].startswith(b"#!") else None
    coding = [line for line in lines if PEP_263_CODING.match(line)]
    return shebang, coding


def _python_tokens(source: bytes) -> tuple[list, list[str]] | None:
    """Significant tokens plus pragma comments; None when the source does not tokenize."""
    significant = []
    pragmas = []
    try:
        for token in tokenize.tokenize(io.BytesIO(source).readline):
            if token.type == tokenize.COMMENT:
                if PYTHON_PRAGMA.search(token.string):
                    pragmas.append(token.string)
            elif token.type != tokenize.NL:
                significant.append((token.type, token.string))
    except (tokenize.TokenError, SyntaxError, UnicodeDecodeError, LookupError):
        return None
    return significant, pragmas


# JavaScript and TypeScript


class _GiveUp(Exception):
    """The lexer cannot be sure what this source means."""


LINE_TERMINATORS = "\n\r\u2028\u2029"
IDENTIFIER_PUNCTUATION = "_$\\"
# Words after which `/` may start a regular expression.
KEYWORDS = frozenset(
    (
        "await break case catch class const continue debugger default delete do else enum "
        "export extends finally for function if import in instanceof let new of return "
        "static switch throw try typeof var void while with yield"
    ).split()
)


def _script_comment_only(before: bytes, after: bytes) -> bool:
    try:
        return _script_tokens(before.decode("utf-8")) == _script_tokens(
            after.decode("utf-8")
        )
    except (UnicodeDecodeError, _GiveUp):
        return False


def _script_tokens(source: str) -> tuple[list, list[str]]:
    """Tokens as (text, separated, newline before) plus pragma comments.

    Each token is a unit whose inner text matters. Comparing the gaps' presence and line
    terminators between them leaves only whitespace amount and comment text free to change.
    """
    lexer = _ScriptLexer(source)
    lexer.run()
    return lexer.tokens, lexer.pragmas


class _ScriptLexer:
    def __init__(self, source: str) -> None:
        self.source = source
        self.position = 0
        self.tokens: list[tuple[str, bool, bool]] = []
        self.pragmas: list[str] = []
        self.braces: list[str] = []
        # The start of the file separates like a line break, so a leading comment can be added.
        self.gap = True
        self.newline = True
        self.last_kind = "start"
        self.last_text = ""

    def run(self) -> None:
        if self.source.startswith("#!"):
            end = self._line_end(0)
            self._emit("shebang", end)
        while self.position < len(self.source):
            self._next()

    def _next(self) -> None:
        source = self.source
        start = self.position
        char = source[start]
        pair = source[start : start + 2]
        if char in LINE_TERMINATORS:
            self.gap = self.newline = True
            self.position += 1
        elif char.isspace() or char == "\ufeff":
            self.gap = True
            self.position += 1
        elif pair == "//":
            self._comment(start, self._line_end(start))
        elif pair == "/*":
            close = source.find("*/", start + 2)
            if close < 0:
                raise _GiveUp("unterminated comment")
            self._comment(start, close + 2)
        elif char == "/":
            if self.last_kind not in ("identifier", "number") and self.last_text != "]":
                raise _GiveUp("a slash that may start a regular expression")
            self._emit("punctuation", start + 1)
        elif char in "'\"":
            self._emit("string", self._string_end(start))
        elif char == "`":
            self._template(start + 1)
        elif char.isdigit() or (
            char == "." and source[start + 1 : start + 2].isdigit()
        ):
            self._emit("number", self._word_end(start + 1))
        elif char.isalnum() or char in IDENTIFIER_PUNCTUATION or ord(char) > 127:
            end = self._word_end(start + 1)
            word = source[start:end]
            self._emit("keyword" if word in KEYWORDS else "identifier", end)
        elif char == "{":
            self.braces.append("block")
            self._emit("punctuation", start + 1)
        elif char == "}" and self.braces and self.braces[-1] == "template":
            self.braces.pop()
            self._template(start + 1)
        else:
            if char == "}" and self.braces:
                self.braces.pop()
            self._emit("punctuation", start + 1)

    def _emit(self, kind: str, end: int) -> None:
        text = self.source[self.position : end]
        self.tokens.append((text, self.gap, self.newline))
        self.gap = self.newline = False
        self.last_kind = kind
        self.last_text = text
        self.position = end

    def _comment(self, start: int, end: int) -> None:
        text = self.source[start:end]
        if SCRIPT_PRAGMA.search(text):
            self.pragmas.append(text)
        self.gap = True
        if any(terminator in text for terminator in LINE_TERMINATORS):
            self.newline = True
        self.position = end

    def _line_end(self, start: int) -> int:
        end = start
        while end < len(self.source) and self.source[end] not in LINE_TERMINATORS:
            end += 1
        return end

    def _word_end(self, start: int) -> int:
        end = start
        while end < len(self.source):
            char = self.source[end]
            if not (
                char.isalnum()
                or char in IDENTIFIER_PUNCTUATION
                or char == "."
                or ord(char) > 127
            ):
                break
            end += 1
        return end

    def _string_end(self, start: int) -> int:
        quote = self.source[start]
        index = start + 1
        while index < len(self.source):
            char = self.source[index]
            if char == "\\":
                index += 3 if self.source[index + 1 : index + 3] == "\r\n" else 2
            elif char == quote:
                return index + 1
            elif char in "\n\r":
                break
            else:
                index += 1
        raise _GiveUp("unterminated string")

    def _template(self, index: int) -> None:
        """Scan a template chunk, from its backtick or `}`, to the closing backtick or the next `${`."""
        while index < len(self.source):
            char = self.source[index]
            if char == "\\":
                index += 2
            elif char == "`":
                self._emit("template", index + 1)
                return
            elif self.source[index : index + 2] == "${":
                self.braces.append("template")
                self._emit("template", index + 2)
                return
            else:
                index += 1
        raise _GiveUp("unterminated template")
