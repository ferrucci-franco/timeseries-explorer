import json, sys, time, subprocess, urllib.request, urllib.error, os
DRV='<scratch>/tmp-ai-driver'; OUT=os.environ.get('RUN_OUT','<scratch>/batch/out')
os.makedirs(OUT, exist_ok=True)
def call(cmd, body=None, timeout=1600):
    req=urllib.request.Request(f'http://127.0.0.1:7788/{cmd}', data=json.dumps(body or {}).encode(), method='POST')
    try: return urllib.request.urlopen(req, timeout=timeout).read().decode()
    except urllib.error.HTTPError as e: raise RuntimeError(f'{cmd}: {e.read().decode()[:600]}')
def ev(js):
    r=call('eval', {'js': js}).strip()
    try: return json.loads(r)
    except Exception: return r
WAIT='''const t0=Date.now(); while(Date.now()-t0<1500000){ if(document.querySelector(".modal-dialog-ai")) return "DIALOG"; if(!document.querySelector(".ai-chat-send").hidden) return "idle"; await new Promise(r=>setTimeout(r,1000)); } return "TIMEOUT"'''
LASTERR='''const a=[...document.querySelectorAll(".ai-chat-log > *")]; const l=a[a.length-1]; return l && l.classList.contains("ai-chat-error") ? l.textContent.slice(0,300) : ""'''
NUSER='''const a=[...document.querySelectorAll(".ai-chat-log > *")]; let i=a.length-1; while(i>0 && !a[i].classList.contains("ai-chat-user")) i--; return i'''
# cancel (evaluation 1.0.0, E28): the turn's WAIT presses the Cancel of the analysis'
# computing pill the first time it shows, and the log says whether it did.
CANCEL='if(!window.__cancelDone){ const b=document.querySelector(".analysis-computing-indicator.active .analysis-cancel-btn"); if(b && b.offsetParent){ b.click(); window.__cancelDone=Date.now(); } } '
# dialog_rules (evaluation 1.0.0): [regex, yes] pairs, the first that matches the
# dialog's text decides; otherwise the scenario's answer queue, then the turn's
# default (True unless the turn says "default_answer": false).
def decide(txt, answers, rules, default):
    import re
    for pat, yes in rules:
        if re.search(pat, txt, re.I): return yes, f'rule /{pat}/'
    if answers: a = answers.pop(0); return a not in (False, 'no', 0), 'queue'
    return default, 'default'
def run_turn(text, answers, cancel=False, rules=(), default=True):
    if cancel: ev('window.__cancelDone=0; return 1')
    call('send' if cancel else 'ask', {'text': text}); dialogs=[]; retries=0
    while True:
        s=ev(WAIT.replace('while(Date.now()-t0<1500000){ ', 'while(Date.now()-t0<1500000){ ' + CANCEL) if cancel else WAIT)
        if 'DIALOG' in s:
            txt=ev('return document.querySelector(".modal-dialog-ai").textContent.slice(0,300)')
            yes, why = decide(txt, answers, rules, default)
            dialogs.append(f'{"YES" if yes else "NO"} ({why}): {txt}'); call('answer', {'yes': yes}); time.sleep(1); continue
        err=ev(LASTERR)
        if err:
            daily=ev('const l=(window.__gemLog||[]).filter(x=>x.status==429); return l.length && /per day/i.test(l[l.length-1].text) ? "DAILY" : ""')
            if daily == 'DAILY':
                print('DAILY QUOTA USED UP: stopping', flush=True); os._exit(3)
        if err and ('not answering' in err or 'Try again' in err or 'quota' in err.lower()) and retries<5:
            retries+=1; time.sleep(75 if retries<3 else 150)
            ev('const b=[...document.querySelectorAll(".ai-chat-log .ai-chat-error button")].pop(); b && b.click(); return 1'); time.sleep(2); continue
        if cancel:
            done=ev('return window.__cancelDone ? "CANCEL pressed" : "CANCEL not exercised: no computing pill showed"')
            dialogs.append(done)
        return dialogs, retries, err
def scenario(sc):
    path=f"{OUT}/{sc['id']}.txt"
    if os.path.exists(path) and not os.environ.get('FORCE'): print('skip', sc['id']); return
    env=dict(os.environ, APPLANG=sc.get('applang','en'))
    if sc.get('lazy'): env['LAZY']='1'
    if sc.get('sheet'): env['SHEET']=sc['sheet']
    for attempt in range(2):
      setup=subprocess.run(['./newsess.sh', sc.get('model','gemini-3.5-flash-lite')]+sc['files'], cwd=DRV, env=env, capture_output=True, text=True).stdout
      if 'chat ready' in setup: break
      time.sleep(10)
    # The plan's second correction: memory-saving mode asked for and a file opened
    # in memory is a failed setup, not a run in memory.
    if sc.get('lazy') and '"mode":"memory"' in setup.replace(' ', ''):
        open(path,'w').write(f"# {sc['id']}  files={sc['files']} lazy=True\n# setup: {setup.strip()[:300]}\n\n## SETUP FAILED: memory-saving mode asked for, a file opened in memory\n")
        print('setup failed', sc['id'], flush=True); return
    if sc.get('pre_js'): ev(sc['pre_js'])
    log=[f"# {sc['id']}  files={sc['files']} lazy={sc.get('lazy',False)}\n# setup: {setup.strip()[:300]}\n"]
    queue=list(sc.get("answers", []))
    for k, turn in enumerate(sc['turns']):
        spec = turn if isinstance(turn, dict) else {'text': turn}
        turn = spec['text']
        if spec.get('if_asks'):
            last = ev('const a=[...document.querySelectorAll(".ai-chat-log .ai-chat-assistant")]; return a.length ? a[a.length-1].textContent : ""')
            if '?' not in str(last):
                log.append(f"\n## TURN {k+1} not sent: the assistant asked nothing ({spec['text']})"); continue
        t0=time.time();         dialogs, retries, err = run_turn(turn, queue, cancel=(k+1) in sc.get('cancel_turns', []), rules=sc.get('dialog_rules', []), default=spec.get('default_answer', True))
        n=int(ev(NUSER))
        tr=json.loads(call('transcript', {'from': n}))
        shot=call('shot', {'name': f"{sc['id']}-t{k+1}"}).strip()
        ui=ev('''const pm=window.app.plotManager; const tabs=[...document.querySelectorAll('.layout-tab, [role=tab]')].map(t=>t.textContent.trim()).filter(Boolean).slice(0,8);
          const plots=[...pm.plots.values()].map(p=>({type:p.type||p.plotType, an:p.analysis?.type||p.analysisType||'', traces:(p.traces||[]).length}));
          const py=document.querySelector('.python-panel, #python-panel'); const modal=document.querySelector('.modal-dialog:not([hidden])');
          return JSON.stringify({tabs, plots, pythonPanelOpen: !!(py && py.offsetParent), modal: modal? modal.textContent.slice(0,120):null, chatWidth: document.querySelector('#ai-chat')?.offsetWidth})''')
        log.append(f"\n## TURN {k+1} ({time.time()-t0:.0f}s, retries {retries}) USER: {turn}\n" + ''.join(f'  DIALOG {d}\n' for d in dialogs) + '\n'.join(x[:3500] for x in tr[1:]) + f"\n[UI] {ui}\n[SHOT] {shot}")
        open(path,'w').write('\n'.join(log))
        time.sleep(20)
    log.append('\n## ERRORS ' + call('errors'))
    open(path,'w').write('\n'.join(log)); print('done', sc['id'], flush=True)
for sc in json.load(open(sys.argv[1])):
    try: scenario(sc)
    except Exception as e: print('FAIL', sc['id'], e, flush=True); open(f"{OUT}/{sc['id']}.txt",'a').write(f'\n## RUNNER FAIL {e}')
    time.sleep(30)
