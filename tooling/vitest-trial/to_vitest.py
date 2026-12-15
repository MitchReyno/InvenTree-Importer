"""Throwaway codemod for the trial: node:test -> vitest in the listed files."""
import re, sys
def split_args(s, start):
    depth = 0; args = []; cur = start; i = start; q = None
    while True:
        c = s[i]
        if q:
            if c == '\\': i += 1
            elif c == q: q = None
        elif c in '\'"`': q = c
        elif c in '([{': depth += 1
        elif c in ')]}':
            if depth == 0:
                args.append(s[cur:i]); return args, i
            depth -= 1
        elif c == ',' and depth == 0:
            args.append(s[cur:i]); cur = i + 1
        i += 1
stats = {}
for path in open(sys.argv[1]).read().split():
    s = open(path).read(); o = s; notes = []
    m = re.search(r"^import (.*) from 'node:test'$", s, re.M)
    names = []
    spec = m.group(1)
    d = re.match(r"(\w+)\s*(?:,\s*)?(\{.*\})?$", spec)
    if d and not spec.startswith('{'):
        names.append(d.group(1)); spec = d.group(2) or ''
    names += [n.strip() for n in spec.strip('{} ').split(',') if n.strip()]
    ren = {'before': 'beforeAll as before', 'after': 'afterAll as after', 'mock': None}
    names = [ren.get(n, n) for n in names if ren.get(n, n)]
    while True:
        k = s.find('t.mock.method(')
        if k < 0: break
        args, end = split_args(s, k + len('t.mock.method('))
        rep = f"vi.spyOn({args[0].strip()}, {args[1].strip()})"
        if len(args) > 2 and args[2].strip():
            rep += f".mockImplementation({','.join(args[2:]).strip()})"
        s = s[:k] + rep + s[end + 1:]
    s = s.replace('t.mock.timers.enable({ apis:', 'vi.useFakeTimers({ toFake:')
    s = s.replace('t.mock.timers.tick(', 'vi.advanceTimersByTime(').replace('t.mock.timers.setTime(', 'vi.setSystemTime(')
    s = s.replace('.mock.restore()', '.mockRestore()')
    s = re.sub(r'\bt\.after\(', 't.onTestFinished(', s)
    if 'vi.' in s and 'vi' not in names: names.append('vi')
    if re.search(r'\bt\.test\(|\bt\.mock\b', s): notes.append('hand: subtests or other t.mock')
    s = s.replace(m.group(0), "import { " + ', '.join(names) + " } from 'vitest'")
    open(path, 'w').write(s)
    stats[path] = notes
hand = {p: n for p, n in stats.items() if n}
print(len(stats), 'files;', len(hand), 'need hand edits:', hand)
