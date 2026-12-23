"""Builds docs/ai-qa/registro-2026-12-gemini.md from this folder's data.

    python3 build_record.py

counts.json (count.py), verdicts.json (read by the criterion of
docs/ai-qa/README.md, section 6), versions.json, lots/ and round1/; the
second round of lots b18-b21 (section 6 of the record, outside the figure)
from verdicts-b18-b21.json, where "resuelto" splits into first attempt and
self-correction by the counts, as in the first.
"""
import datetime as dt
import json, os
from collections import Counter, OrderedDict

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', '..', 'registro-2026-12-gemini.md')
c = json.load(open(os.path.join(HERE, 'counts.json'), encoding='utf-8'))
v = {x['id']: x for x in json.load(open(os.path.join(HERE, 'verdicts.json'), encoding='utf-8'))}
versions = json.load(open(os.path.join(HERE, 'versions.json'), encoding='utf-8'))
LOTS = [f'b{i}' for i in range(1, 18)]
VLABEL = OrderedDict([('primer_intento', 'resuelto al primer intento'), ('autocorreccion', 'resuelto tras autocorrección'),
                      ('app', 'no resuelto: problema de la app'), ('modelo', 'no resuelto: problema del modelo'),
                      ('excluido', 'excluido')])
AREAS = ['archivos y formatos', 'gráficos y paneles', 'análisis', 'herramientas de datos', 'Python',
         'archivos grandes y cancelar', 'exportar y guardar', 'pedidos ambiguos o difíciles']
TAHITI = dt.timedelta(hours=-10)
tahiti = lambda s: (dt.datetime.fromisoformat(s) + TAHITI).strftime('%d/%m %H:%M')
esc = lambda s: (s or '').replace('|', '\\|').replace('\n', ' ')
pct = lambda n, d: f'{100*n/d:.0f} %' if d else '—'

ids = sorted((k for k in c if c[k]['lot'] in LOTS), key=lambda k: (LOTS.index(c[k]['lot']), c[k]['started_utc']))
n = len(ids)
L = []
w = L.append
w('# Registro: pruebas del asistente con Gemini, diciembre de 2026')
w('')
w('Generado por [`runs/2026-12-gemini/build_record.py`](runs/2026-12-gemini/build_record.py); no se edita a mano.')
w('Criterio de veredicto: [`README.md`, sección 6](README.md#6-registro-de-las-corridas-y-criterio-de-veredicto).')
w('Horas en Tahití (UTC−10).')
w('')
w('> **Esto no es una evaluación.** Entre lote y lote se corrigió la app y varios escenarios se repitieron')
w('> para comprobar un arreglo: las cifras de abajo describen el proceso de prueba y corrección, no una')
w('> versión. La evaluación de una versión fija es [`evaluacion-1.0.0.md`](evaluacion-1.0.0.md).')
w('')
w('## 1. Resumen')
w('')
tot_turns = sum(c[k]['turns'] for k in ids); tot_rej = sum(c[k]['rejected_calls'] for k in ids)
w(f'- **{n} escenarios** guardados en 17 lotes, **{tot_turns} turnos**, **{tot_rej} llamadas rechazadas**, '
  f'del {tahiti(c[ids[0]]["started_utc"])} al {tahiti(max(c[k]["ended_utc"] for k in ids))}.')
models = Counter(c[k]['model'] for k in ids)
w('- Modelo: ' + ', '.join(f'`{m}` ({k} escenarios)' for m, k in models.items()) + ', clave gratuita de Google AI Studio, '
  'chat de la app en el navegador (Chromium sin interfaz), idioma de la app inglés salvo donde se indica.')
w('- Un script hizo de usuario: abrió una página nueva por escenario, cargó los archivos, escribió cada turno, '
  'contestó los diálogos (Sí, salvo un «No» pedido por el escenario) y guardó la conversación completa.')
w('- Los veredictos los asignaron cuatro subagentes que leyeron cada transcripción completa con el criterio '
  'escrito, verificando cada número contra el valor verdadero (calculado de los archivos de prueba); la sesión que '
  'corrió las pruebas revisó todos los veredictos no triviales y aplicó la división primer intento / autocorrección '
  'mecánicamente desde los conteos. La columna «confianza» es la del lector.')
w('')
w('| Veredicto | Escenarios | % |')
w('|---|---:|---:|')
vc = Counter(v[k]['verdict'] for k in ids)
for key, label in VLABEL.items():
    if vc[key] or key != 'excluido':
        w(f'| {label} | {vc[key]} | {pct(vc[key], n)} |')
w(f'| **total** | **{n}** | |')
w('')
fixed = sum(1 for k in ids if v[k]['verdict'] in ('app', 'modelo') and v[k]['fixed_by'] != 'pendiente')
pend = sum(1 for k in ids if v[k]['verdict'] in ('app', 'modelo') and v[k]['fixed_by'] == 'pendiente')
w(f'De los {vc["app"] + vc["modelo"]} no resueltos, {fixed} tienen un PR que corrige la causa (en la app, o en las '
  f'descripciones e instrucciones que lee el modelo) y {pend} quedan pendientes; todos los pendientes son del modelo '
  '(sección 5).')
w('')
w('| Área | Escenarios | 1.er intento | autocorr. | app | modelo |')
w('|---|---:|---:|---:|---:|---:|')
for a in AREAS:
    ks = [k for k in ids if v[k]['area'] == a]; ac = Counter(v[k]['verdict'] for k in ks)
    w(f'| {a} | {len(ks)} | {ac["primer_intento"]} | {ac["autocorreccion"]} | {ac["app"]} | {ac["modelo"]} |')
w('')
w('## 2. Lotes y versión de la app')
w('')
w('La versión es el código que servía la app al empezar cada escenario, reconstruida del registro de `git reflog` '
  'de las copias de trabajo y de la hora de inicio de cada transcripción ([`versions.json`](runs/2026-12-gemini/versions.json)). '
  '«+wip» quiere decir que se servían además cambios aún sin commitear, que entraron en el commit indicado. '
  'Todos los commits están en GitHub, en la rama de su PR. La versión no sale de lo que muestra la app: '
  'su build (`APP_VERSION` 0.8.0, el commit y la fecha) se fija al arrancar el servidor de desarrollo, no cambia con '
  'los commits siguientes ni marca los cambios sin commitear.')
w('')
w('| Lote | Escenarios | Turnos | Desde | Hasta | Versión de la app |')
w('|---|---:|---:|---|---|---|')
for lot in LOTS:
    ks = [k for k in ids if c[k]['lot'] == lot]
    vs = OrderedDict()
    for k in ks: vs.setdefault(c[k]['app_version'], 0); vs[c[k]['app_version']] += 1
    vtxt = '; '.join(f'{versions[x]["desc"]}' + (f' ({m} esc.)' if len(vs) > 1 else '') for x, m in vs.items())
    w(f'| {lot} | {len(ks)} | {sum(c[k]["turns"] for k in ks)} | {tahiti(min(c[k]["started_utc"] for k in ks))} | '
      f'{tahiti(max(c[k]["ended_utc"] for k in ks))} | {esc(vtxt)} |')
w('')
w('Escenarios guardados dos veces con el mismo id: la segunda corrida sobrescribió la primera transcripción, y '
  'el escenario figura en el lote que la produjo (`x13-startover-no`, `x14-fr`, `x15-axis-names`: b7; '
  '`x04b-motor90`: b17; `x06b-report`: b16). En el lote b1, cuatro escenarios se volvieron a correr tras el arreglo '
  'de la carga de HDF5 y de los idiomas italiano y chino del banco de pruebas.')
w('')
w('## 3. Tabla por escenario')
w('')
w('Turnos y llamadas rechazadas los cuenta [`count.py`](runs/2026-12-gemini/count.py); «reint.» son los reintentos '
  '(un `run_python` que lanzó una excepción y se volvió a correr, o el reenvío de una llamada mal formada). El id '
  'enlaza la transcripción. Modelo: `gemini-3.1-flash-lite` en todos.')
w('')
w('| Id | Lote | Pedido | Archivo o ejemplo | Turnos | Rech. | Reint. | Veredicto | PR | Motivo | Conf. |')
w('|---|---|---|---|---:|---:|---:|---|---|---|---|')
short = {'primer_intento': '1.er intento', 'autocorreccion': 'autocorrección', 'app': '**app**', 'modelo': '**modelo**', 'excluido': 'excluido'}
for k in ids:
    e, x = c[k], v[k]
    files = ', '.join(e['files']) or '—'
    if e.get('loaded_mode') == 'lazy': files += ' (ahorro de memoria)'
    if e['language'] != 'en': files += f' · app en {e["language"]}'
    pr = x['fixed_by'] if x['verdict'] in ('app', 'modelo') else (x['fixed_by'] or '—')
    w(f'| [`{k}`](runs/2026-12-gemini/transcripts/{k}.txt) | {e["lot"]} | {esc(x["pedido"])} | {esc(files)} | {e["turns"]} | '
      f'{e["rejected_calls"]} | {e["retries"]} | {short[x["verdict"]]} | {pr} | {esc(x.get("motivo"))} | {x["confidence"]} |')
w('')
w('## 4. Primera ronda: 29 pedidos, sin formato común')
w('')
w('Antes de los lotes, el 21/12 de 00:44 a 03:46 (Tahití), se hicieron 29 pedidos a mano, uno por uno, con modelos '
  'distintos y otros archivos. **No tienen formato común:** no hay transcripción completa por pedido (sólo el pedido '
  'y la respuesta final, extraídos del registro de la sesión: [`round1/asks.json`](runs/2026-12-gemini/round1/asks.json)), '
  'varios se reenviaron tras un arreglo, y no se les asigna veredicto. Lo que se encontró está numerado en las notas de '
  'trabajo ([`findings-notas-de-trabajo.md`](runs/2026-12-gemini/findings-notas-de-trabajo.md), puntos 1–48); los '
  'arreglos entraron en el PR #573. La versión servida fue la rama de #573, que partió de `main` en cbe1000 y '
  'sumó sus commits durante la ronda (155ec7a … 4786ece). Los archivos se regeneran con '
  '[`data-gen/make_round1.py`](runs/2026-12-gemini/data-gen/make_round1.py).')
w('')
w('| N.º | Hora | Pedido | Archivo o ejemplo | Envíos | Modelo | Notas (puntos) |')
w('|---|---|---|---|---:|---|---|')
L.extend(open(os.path.join(HERE, 'round1', 'table.md'), encoding='utf-8').read().splitlines())
w('')
w('«Envíos» cuenta el pedido y sus reenvíos (tras un error del proveedor o un arreglo); un pedido seguido de una '
  'insistencia del usuario («Seguí desde donde quedaste») cuenta como uno.')
w('')
w('## 5. Lo que quedó sin resolver')
w('')
w('### Escenarios no resueltos sin arreglo')
w('')
for k in ids:
    x = v[k]
    if x['verdict'] in ('app', 'modelo') and x['fixed_by'] == 'pendiente':
        w(f'- [`{k}`](runs/2026-12-gemini/transcripts/{k}.txt) ({x["verdict"]}): {esc(x["motivo"])}')
w('')
w('### Patrones que siguen abiertos')
w('')
w('Agrupando los pendientes de arriba; ninguno tiene hoy un arreglo en la app.')
w('')
for line in [
    '**Medir sobre datos con ruido (modelo).** El sobrepico sale del máximo con ruido (39,5–40,2 % frente a 37,2 %: '
    '`x02`, `y01`, `z04`, `r02`, `x06`, `x06b`), el establecimiento al 2 % se lee a ojo (3,5–3,7 s frente a 2,25 s), '
    'el inicio de un escalón se toma de un mínimo de ruido (`x04b`), y el ruido de tres ensayos se compara con la '
    'desviación de toda la señal (`t08`, `s03`). La app da las herramientas (ajustes, cursores, estadísticas por '
    'rango); el modelo no las usa para eso.',
    '**Detectar latidos (modelo).** Umbrales fijos sobre una señal con deriva pierden o suman latidos (`03`, `20`, `r04`).',
    '**Unidades inventadas (modelo).** «V», «m», «Volts» para señales sin unidad (`r01`, también con la nota de la app '
    'que pide decir que es una suposición).',
    '**Leer a ojo de una captura (modelo).** Frecuencias y extremos leídos de la imagen (`w02`, `y10`, `w13`).',
    '**Razonamiento filtrado (modelo y proveedor).** Texto en inglés del razonamiento como respuesta (`w02`, `z04`); '
    '#617 quita el caso en que viene junto a llamadas, no el de una respuesta sola.',
    '**Nombres internos en las respuestas (modelo).** `save_view`, `show_help`, `f1`, ids de gráficos (`u14`, `n12`).',
    '**Ajuste mal planteado (modelo).** Primer orden sin offset sobre todo el rango cuando el escalón está a 60 s (`u06`).',
]:
    w(f'- {line}')
w('')
w('### De la primera ronda y de las notas, sin arreglo')
w('')
for line in [
    'La app no tiene espectrograma (puntos 48 y `w02`): se dibuja con Python.',
    'Un ajuste no informa incertidumbres de sus parámetros; desde #575 la descripción lo dice y el modelo debe '
    'decirlo (punto U2).',
    'El chirp de `create_dataset` no acepta f0 = 0 (punto 47), igual que el formulario de la app.',
    'No hay anotaciones en un gráfico ni marcas en una imagen exportada; desde #573 la respuesta lo dice (punto 46).',
    'No hay grosor de línea por señal ni un título de eje libre (desde #575, el modelo debe decirlo).',
    'El histograma pierde el zoom en X al quitar una señal (punto U13).',
]:
    w(f'- {line}')
w('')
w('### Del banco de pruebas')
w('')
for line in [
    '`n06-deny-close` se escribió sin su «No» (falta `"answers"` en el lote): probó un cierre aceptado, no uno negado. '
    'El caso negado lo cubren `v15-deny` y `x13-startover-no`.',
    '`x07-lazy-fft` y `y05-lazy-max` pidieron modo ahorro de memoria sobre un HDF5, que no lo tiene: corrieron en memoria. '
    'La columna de archivo dice el modo real (el que informa `get_state`; la línea `setup` del banco lee una propiedad '
    'que no existe y dice siempre `false`).',
    '`x04c-motor90` hizo 1 de sus 2 turnos: se agotó la cuota diaria del modelo. Se juzga el turno 1.',
    'La primera versión de `count.py` sólo reconocía «failed» en inglés y no contaba tres llamadas rechazadas de '
    '`23-it-moving-average` (en italiano); corregido antes de armar la tabla (50 rechazadas, no 47).',
]:
    w(f'- {line}')
w('')
# ─── 6. Second round: lots b18–b21 ───────────────────────────────────────
LOTS2 = ['b18', 'b19', 'b20', 'b21', 'b21b']
v2 = {x['id']: dict(x) for x in json.load(open(os.path.join(HERE, 'verdicts-b18-b21.json'), encoding='utf-8'))}
for k, x in v2.items():
    if x['verdict'] == 'resuelto':
        x['verdict'] = 'autocorreccion' if c[k]['rejected_calls'] or c[k]['retries'] else 'primer_intento'
ids2 = sorted(v2, key=lambda k: (LOTS2.index(c[k]['lot']), c[k]['started_utc']))
counted2 = [k for k in ids2 if v2[k]['verdict'] != 'excluido']
n2 = len(counted2)
w('## 6. Segunda ronda: lotes b18–b21, fuera de la cifra')
w('')
w(f'El 22/12 de {tahiti(min(c[k]["started_utc"] for k in ids2))[6:]} a {tahiti(max(c[k]["ended_utc"] for k in ids2))[6:]} (Tahití), '
  f'{len(ids2)} escenarios más con el mismo banco, el mismo modelo y el mismo criterio, sobre temas que la primera '
  'serie no cubría: análisis sobre el archivo grande en modo ahorro de memoria, pestañas y tableros, comparar '
  'corridas, pedidos que sólo valen en escritorio, francés e italiano, Python con paquetes, ejemplos de la app. '
  '**No forman parte de la cifra de las secciones 1–3**: entre lote y lote se corrigió la app (PR #622) y siete '
  'escenarios se repitieron para comprobar los arreglos (los «Repetición de …»). '
  f'Uno queda excluido por un error del banco; se cuentan {n2}.')
w('')
w(f'- **{n2} escenarios**, **{sum(c[k]["turns"] for k in counted2)} turnos**, '
  f'**{sum(c[k]["rejected_calls"] for k in counted2)} llamadas rechazadas**. Los veredictos los asignó la sesión que '
  'corrió las pruebas, verificando cada número contra los datos; la división primer intento / autocorrección sale de '
  'los conteos. La hora de inicio es aproximada (fin de la transcripción menos la duración de sus turnos).')
w('')
w('| Veredicto | Escenarios | % |')
w('|---|---:|---:|')
vc2 = Counter(v2[k]['verdict'] for k in counted2)
for key, label in VLABEL.items():
    if key != 'excluido':
        w(f'| {label} | {vc2[key]} | {pct(vc2[key], n2)} |')
w(f'| **total** | **{n2}** | |')
w('')
w('| Lote | Escenarios | Turnos | Desde | Hasta | Versión de la app |')
w('|---|---:|---:|---|---|---|')
for lot in LOTS2:
    ks = [k for k in ids2 if c[k]['lot'] == lot]
    vs = OrderedDict()
    for k in ks: vs.setdefault(c[k]['app_version'], 0); vs[c[k]['app_version']] += 1
    vtxt = '; '.join(f'{versions[x]["desc"]}' + (f' ({m} esc.)' if len(vs) > 1 else '') for x, m in vs.items())
    w(f'| {lot} | {len(ks)} | {sum(c[k]["turns"] for k in ks)} | {tahiti(min(c[k]["started_utc"] for k in ks))} | '
      f'{tahiti(max(c[k]["ended_utc"] for k in ks))} | {esc(vtxt)} |')
w('')
w('b21b es un solo escenario: el de b21 que nombró un archivo inexistente, con los archivos correctos.')
w('')
w('| Id | Lote | Área | Pedido | Archivo o ejemplo | Turnos | Rech. | Reint. | Veredicto | PR | Motivo | Conf. |')
w('|---|---|---|---|---|---:|---:|---:|---|---|---|---|')
for k in ids2:
    e, x = c[k], v2[k]
    files = ', '.join(e['files']) or '—'
    if e.get('loaded_mode') == 'lazy': files += ' (ahorro de memoria)'
    pr = x['fixed_by'] if x['verdict'] in ('app', 'modelo') else (x['fixed_by'] or '—')
    w(f'| [`{k}`](runs/2026-12-gemini/transcripts/{k}.txt) | {e["lot"]} | {x["area"]} | {esc(x["pedido"])} | {esc(files)} | '
      f'{e["turns"]} | {e["rejected_calls"]} | {e["retries"]} | {short[x["verdict"]]} | {pr} | {esc(x.get("motivo"))} | {x["confidence"]} |')
w('')
w('### Sin resolver en la segunda ronda')
w('')
for k in ids2:
    x = v2[k]
    if x['verdict'] in ('app', 'modelo') and x['fixed_by'] == 'pendiente':
        w(f'- [`{k}`](runs/2026-12-gemini/transcripts/{k}.txt) ({x["verdict"]}): {esc(x["motivo"])}')
w('')
w('Las causas de los demás no resueltos se corrigieron en #622, y sus repeticiones lo comprueban.')
w('')
w('### Comprobación de los arreglos de #624')
w('')
w('Los cuatro pendientes se corrieron otra vez sobre la rama de #624, dos veces cada uno (lote b22, que no se cuenta '
  'arriba; transcripciones en [`checks/`](runs/2026-12-gemini/checks/)):')
w('')
for line in [
    '`b20-lazy-derivative` (idioma): castellano en 2 de 2 (`b22-deriv-1`, `-2`). Cerrado por #624.',
    '`b20-weather-heatmap` (hora típica): 02:00 en 2 de 2 (`b22-heatmap-1`, `-2`), con la fila de media más alta que '
    'ahora da el resultado. Cerrado por #624.',
    '`b21-fr-fit-3` (primer orden con offset): τ 85,06 s en `b22-fr-fit-2`; `b22-fr-fit-1` advierte y propone el modelo '
    'con offset antes de ajustarlo. Cerrado por #624.',
    '`b21-runs-overlay-fixed` (ganadora por ruido): run2 en 4 de 4 (`b22-runs90-1`, `-2`, y `b22-runs90-v2-1`, `-2` '
    '(lote b22b) con una regla más explícita, que no se conservó). Sigue pendiente.',
]:
    w(f'- {line}')
w('')
open(OUT, 'w', encoding='utf-8').write('\n'.join(L))
print('wrote', os.path.relpath(OUT), len(L), 'lines')
