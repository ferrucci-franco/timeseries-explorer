import sys, re, json
for path in sys.argv[1:]:
    txt=open(path).read()
    print('='*100); 
    for block in re.split(r'\n(?=## |\[TOOL\]|\[ai-chat|\[UI\]|\[SHOT\])', txt):
        b=block.strip()
        if b.startswith('# ') : print(b.split('\n')[0]); continue
        if b.startswith('## TURN') or b.startswith('## ERRORS') or b.startswith('## RUNNER'): print('\n'+b[:600]); continue
        if b.startswith('[TOOL]'):
            head=b.split('\n')[0]
            m=re.search(r'What the assistant sent\n(.*?)\nWhat went back', b, re.S)
            args=re.sub(r'\s+',' ',m.group(1))[:400] if m else ''
            line=f'  {head}  {args}'
            if 'failed' in head or '"ok": false' in b:
                e=re.search(r'"message": "(.*?)"', b); line+=f'\n      ERR: {e.group(1)[:400] if e else ""}'
            print(line); continue
        if b.startswith('[UI]') or b.startswith('[SHOT]'): print('  '+b[:400]); continue
        if 'ai-chat-meta' in b: continue
        if 'ai-chat-assistant' in b or 'ai-chat-error' in b or 'ai-chat-msg' in b: print('  >> '+b[:3000])
