"""Counts what the record's table takes from the transcripts by itself.

    python3 count.py            -> counts.json (one entry per scenario)

Turns, rejected calls (a command answered with an error code, `failed: <code>`
in English, `non riuscito: <code>` in Italian and so on, less a
`denied_by_user` the lot's script asked for with "answers": ["no"]), and
retries (a run_python whose code raised, run again; the app re-asking after a
malformed call). The verdict is not counted: it is read, by the criterion in
docs/ai-qa/README.md, section 6.
"""
import glob, json, os, re

HERE = os.path.dirname(os.path.abspath(__file__))
LOT_ORDER = lambda p: int(re.findall(r'\d+', os.path.basename(p))[0])

def scenarios():
    last = {}
    for path in sorted(glob.glob(os.path.join(HERE, 'lots', 'b*.json')), key=LOT_ORDER):
        lot = os.path.basename(path)[:-5]
        for sc in json.load(open(path, encoding='utf-8')):
            last[sc['id']] = (lot, sc)   # a later lot that runs an id again overwrote its transcript
    return last

def count(text, sc):
    turns = re.findall(r'^## TURN \d+ \((\d+)s, retries (\d+)\) USER: (.*)$', text, re.M)
    # the status is in the app's language ('failed', 'non riuscito', ...); a rejected
    # call is the one whose status carries an error code: '<status>: <code> · <n> ms'
    failed = re.findall(r'^\[TOOL\] ⚙ (\S+) · [^·\n]+?: ([a-z_]+) · \d+ ms', text, re.M)
    scripted_no = any(str(a).lower() in ('no', 'false', '0') for a in sc.get('answers', []))
    rejected = [f'{name}:{code}' for name, code in failed if not (code == 'denied_by_user' and scripted_no)]
    py_errors = 0
    for block in re.split(r'^\[TOOL\] ⚙ ', text, flags=re.M)[1:]:
        if re.match(r'run_python · [^·:\n]+ · \d+ ms', block) and re.search(r'"ok": false|Traceback \(most recent call last\)', block):
            py_errors += 1
    malformed = len(re.findall(r'malformed|MALFORMED_FUNCTION_CALL|could not write the call', text))
    provider_retries = sum(int(r) for _, r, _ in turns)
    return {
        'turns': len(turns),
        'seconds': sum(int(s) for s, _, _ in turns),
        'requests': [t for _, _, t in turns],
        'rejected_calls': len(rejected),
        'rejected': rejected,
        'retries': py_errors + malformed + provider_retries,
        'python_errors': py_errors,
        'dialogs_yes': len(re.findall(r'^\s*DIALOG YES|^YES: ', text, re.M)),
        'dialogs_no': len(re.findall(r'^\s*DIALOG NO|^NO: ', text, re.M)),
        'runner_fail': bool(re.search(r'RUNNER FAIL|DAILY QUOTA USED UP', text)),
    }

if __name__ == '__main__':
    out = {}
    for sid, (lot, sc) in scenarios().items():
        path = os.path.join(HERE, 'transcripts', f'{sid}.txt')
        if not os.path.exists(path):
            continue
        # the mode the file really opened in, as the app's get_state reports it (the
        # runner's own setup line reads a property that does not exist: always false)
        modes = set(re.findall(r'"mode": "(memory|lazy)"', open(path, encoding='utf-8').read()))
        entry = {'lot': lot, 'loaded_mode': '/'.join(sorted(modes)) or None, 'files': sc.get('files', []), 'lazy': bool(sc.get('lazy')),
                 'model': sc.get('model'), 'language': sc.get('applang') or 'en',
                 'scripted_answers': sc.get('answers', []), 'turns_planned': len(sc.get('turns', []))}
        entry.update(count(open(path, encoding='utf-8').read(), sc))
        out[sid] = entry
    # when each run started and ended, and the code it was served: taken once from the
    # transcripts' file times and the checkouts' reflog (versions.json); not recomputable here
    times = json.load(open(os.path.join(HERE, 'run_times.json'), encoding='utf-8'))
    for sid, entry in out.items():
        entry.update(times[sid])
    json.dump(out, open(os.path.join(HERE, 'counts.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(len(out), 'scenarios,', sum(e['turns'] for e in out.values()), 'turns,',
          sum(e['rejected_calls'] for e in out.values()), 'rejected calls,',
          sum(1 for e in out.values() if e['runner_fail']), 'runner failures,',
          sum(1 for e in out.values() if e['turns'] < e['turns_planned']), 'cut short')
