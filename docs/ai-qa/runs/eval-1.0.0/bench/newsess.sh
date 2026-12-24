#!/bin/bash
# newsess.sh <model> <files...> [LAZY=1]: fresh page, load, start chat (python level), log gemini responses
D=<scratch>/data
M=$1; shift
./c.sh open "{\"lang\":\"${APPLANG:-en}\"}" >/dev/null
[ -n "$LAZY" ] && ./c.sh eval '{"js":"window.app._saveAdvancedSettings({ ...window.app.advancedSettings, csvFullLoadMb: 1 }); return 1"}' >/dev/null
# A file of the repository (test-files/..., evaluation 1.0.0) is read from REPO; the others from D.
REPO=${REPO:-<scratch>/wt}
FILES=$(for f in "$@"; do case "$f" in test-files/*) printf "\"%s/%s\"," "$REPO" "$f";; *) printf "\"%s/%s\"," "$D" "$f";; esac; done | sed "s/,$//")
./c.sh load "{\"files\":[$FILES]${SHEET:+,\"sheet\":\"$SHEET\"}}" | tr -d '\n '; echo
./c.sh eval '{"js":"document.querySelectorAll(\".dismissible-notice button\").forEach(b=>/Got|Entendido|OK/i.test(b.textContent)&&b.click()); if(!window.__gemLog){window.__gemLog=[]; const f=window.fetch; window.fetch=async (...a)=>{ const r=await f(...a); if(String(a[0]).includes(\"googleapis\")){ r.clone().text().then(t=>window.__gemLog.push({status:r.status, text:t.slice(0,4000)})); } return r; }; } return 1"}' >/dev/null
./c.sh setup "{\"level\":\"python\",\"model\":\"$M\"}"
