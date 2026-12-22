"""Counts what the record's table takes from the transcripts by itself.

    python3 count.py            -> counts.json (one entry per scenario)

Turns, rejected calls (a command answered `failed: <code>`, less a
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
    failed = re.findall(r'^\[TOOL\] ⚙ (\S+) · failed: (\w+)', text, re.M)
    scripted_no = any(str(a).lower() in ('no', 'false', '0') for a in sc.get('answers', []))
    rejected = [f'{name}:{code}' for name, code in failed if not (code == 'denied_by_user' and scripted_no)]
    py_errors = 0
    for block in re.split(r'^\[TOOL\] ⚙ ', text, flags=re.M)[1:]:
        if block.startswith('run_python · done') and re.search(r'"ok": false|Traceback \(most recent call last\)', block):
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
        entry = {'lot': lot, 'files': sc.get('files', []), 'lazy': bool(sc.get('lazy')),
                 'model': sc.get('model'), 'language': sc.get('applang') or 'en',
                 'scripted_answers': sc.get('answers', []), 'turns_planned': len(sc.get('turns', []))}
        entry.update(count(open(path, encoding='utf-8').read(), sc))
        out[sid] = entry
    json.dump(out, open(os.path.join(HERE, 'counts.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(len(out), 'scenarios,', sum(e['turns'] for e in out.values()), 'turns,',
          sum(e['rejected_calls'] for e in out.values()), 'rejected calls,',
          sum(1 for e in out.values() if e['runner_fail']), 'runner failures,',
          sum(1 for e in out.values() if e['turns'] < e['turns_planned']), 'cut short')
