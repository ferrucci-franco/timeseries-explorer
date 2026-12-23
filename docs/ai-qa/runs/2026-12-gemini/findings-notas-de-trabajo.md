# Hallazgos — prueba del asistente con Gemini (21/12/2026)

1. **Modelo por defecto retirado**: `gemini-2.5-flash-lite` → 404 "no longer available to new users". El chat falla en el primer mensaje con la configuración de fábrica. (src/ai/providers.js)
2. **LaTeX sin renderizar**: Gemini responde con `$t = 0$`, `$9.999\text{ s}$`; el panel muestra los dólares y las barras.
3. **Error transitorio (503 / 429) corta el turno**: Gemini free devuelve "high demand" seguido; el turno muere a mitad del bucle de herramientas, sin reintento ni botón Continuar. El usuario tiene que escribir "seguí". (providers.js readProviderResponse → provider_down; chat-loop sin retry)
4. **Markdown**: viñetas `* ` / `- ` se muestran con el asterisco literal; `**`u`**` muestra los backticks; `*itálica*` literal. (renderChatText en ai-chat-methods.js)
5. (modelo) Tiempo de establecimiento 2% = 8.997 s sobre datos con ruido (real ≈ 2.7 s) sin advertencia; sobrepico 39.8% (real 37.2%) por tomar el máximo del ruido. No es bug de la app.
6. (modelo) Dejó un curve-fit "None" sobre `u` abierto sin usarlo.
   → ARREGLADO en el árbol local: reintento con espera (5/15/30 s, o el "retry in Xs" de Gemini; no para la cuota diaria) + botón "Reintentar". Verificado en vivo: 503 y 429 recuperados dentro del turno.
7. (OK) FFT + detrend + flattop: 0.80 g @ 6.96 Hz y 0.30 g @ 50 Hz = valores verdaderos; deriva quitada 0.09083/s = numpy polyfit.
8. (modelo) Con Hann dijo "quitando la media" como si fuera lo pedido (detrend); el usuario tuvo que insistir. flash-lite.
9. (OK) Identificación 2º orden con scipy curve_fit: K=1.00, ζ=0.30, ωn=5.00 (verdad 1, 0.3, 5); y_model graficado junto a y. Pero (modelo) ignoró "instalá python-control con pip" sin decirlo.
10. (UI, no IA) El aviso "Memory-saving mode" (z-index 2450) tapa el menú ☰ abierto (z-index 1000): los ítems de arriba (Create data… Assistant) no se pueden clicar mientras el aviso está.
11. **MALFORMED_FUNCTION_CALL de Gemini → turno termina en blanco** (sólo "0 out", sin texto ni aviso). Pasó 2 veces en 2 preguntas con el archivo grande (run_python con código largo). → ARREGLADO local: se le vuelve a pedir (hasta 2 veces, con aviso en el panel) y si no, una nota; respuesta vacía también se dice.
12. (modelo) Para "cuándo cambió la carga" flash-lite intentó `run_data_tool` "trend" (no existe), luego zoom + capture_plot varias veces en vez de calcular.
13. (OK, lazy 2M filas) cambio en 120 s; RMS 7.11 A / 17.77 A (verdad 7.106 / 17.77). El reintento salvó el turno con 3 × 503 seguidos.
14. FFT "de 0 a 100 s": el modelo hizo set_x_range (zoom) y el FFT corrió sobre las 2 000 000 muestras (range full), pero dijo "con el tramo de 0 a 100 s". → descripción de set_x_range aclara que sólo cambia la vista. Resultado: f0 314 V (Hann), 5º 4.04 %, 7º 1.95 %, THD 4.48 % (verdad 4.47 %). Malformed-retry verificado en vivo.
15. **set_analysis fallido igual cambiaba el análisis**: "trend" con `range` → invalid_arguments, pero el gráfico quedó en trend y el histograma desapareció. → ARREGLADO local: se valida todo antes de cambiar el modo.
16. **El modelo recortó el archivo entero (set_file_transform crop 6–10 s) para sacar estadísticas** tras el "no" a Python, sin avisar ni deshacerlo. → descripciones de set_file_transform y describe_signal aclaradas. Mejora pendiente: describe_signal sin desviación estándar ni rango (σ≈0.020 derivado de rms y media).
17. (OK) "No" a Python respetado: no lo reintentó por otro lado prohibido.
18. capture_plot con chart "histogram" tras perder el histograma → chart_not_found (consecuencia de 15).
19. (OK) Botón "Reintentar" reenvía el pedido (verificado). gemini-3.5-flash y gemini-flash-latest (sirve gemini-3.8-flash) muy saturados: 4+ × 503 seguidos.
20. El modelo usó `show_help` (2 veces) para informarse; cada una abre la Ayuda modal encima del trabajo del usuario. Descripción dice "for the user to read".
21. (modelo) Con "no" a Python, gemini-3.8-flash no fue a curve-fit first-order (que existe) sino a leer la ayuda.
22. (OK) Francés, ejemplo Lorenz: retrato de fase x–z, Pearson r=0.889, xcorr pico 0.98 a 0.075 s (x detrás de y, coherente con dx/dt=σ(y−x)).
23. **Error de validación sin nombre**: "(arguments) has arguments that do not apply here" — el modelo tardó 3 intentos en adivinar que sobraba `file`. → ARREGLADO: nombra los argumentos (`: file`) + test.
24. **Diálogo "Its signals () are removed"** al convertir el gráfico de animación 3D del ejemplo (sin señales listadas). → ARREGLADO: "What it shows now is removed." en 5 idiomas.
25. (OK) Cursores: el modelo (sin Python) hizo zoom + captura y los ubicó a ojo en 1.66 / 2.96 s → Td 1.30 s (verdad 1.317 s). No usó "jump" al máximo.
26. (OK) create_formula error = u − y y export CSV con diálogo "Save a file?": 10 000 filas, error = u − y exacto.
27. CSV exportado con encabezado "time []" cuando el tiempo no tiene unidad. → ARREGLADO: "time".
28. (OK) Welch PSD con scipy, script en pestaña welch_psd.py, plot_python_variable + log Y; piso 2.38e-6 g²/Hz (teoría 2σ²/fs = 2.5e-6). 
29. **Eje X de un dataset de Python con eje propio (frecuencia) rotulado "f [s]"**. → ARREGLADO: eje propio sin unidad = sólo su nombre; e2e-python-plot lo comprueba.
30. [FIXED in PR #573, catalog] FFT amplitude via rectangular window + pow2 padding: 9.59 A for 10.00 A. windowType now explains flattop.
31. [model] lowpass "sin desfasar la fundamental": zero-phase OK, but cutoff 75 Hz for 50 Hz attenuates 3.8%. Lazy filtfilt matches scipy to 1e-10 (verified via in-app Python on 2M rows).
32. [infra] PR CI did not run after pushes: PR had a merge conflict with main (same validator fix landed in #57x). Merged main.
33. [FIXED] Heatmap day-hour in squeezed plot: Plotly "axis scaling" error reported as analysis error; model silently switched analysis. AI also only saw "see message in side panel".
34. [FIXED] lazy CSV export still "time []" (CI caught parity).
35. [model] Asked "senza Python", model still used run_python for hottest hour. Results right (66.65/41.80 kW, January 57.21, 15:00 16.97 °C).
36. [FIXED] Integral of July ended at 07-31T23:00 → one hour short; Range now says whole periods end at the next start.
37. [OK] Project ZIP saved via save_view and reopened in a fresh page: plots + heatmap restored.
38. [OK/zh] First-order fit via curve-fit in Chinese: τ 85.06 (85), K 45.04 (45), y0 19.95 (20). Model wrote 約 (JP/trad) for 约. set_x_range refused in curve-fit mode (by design, clear message).
39. [FIXED] heatmap squeeze: first fix (height threshold) broke a 19px heatmap Plotly can draw (create-data-energy e2e); reworked to react only to Plotly's error. Plotly.Plots.resize throws uncaught from its timer for squeezed panes.
40. [OK] Lazy 2M rows: Python sliding RMS 7.11/17.77 A. close_file denied → file kept, model said so.
41. [FIXED] Correlation analysis replaces scatter; model read r=0.011 as "no relation" (U-shape). Catalog guidance → retest correct.
42. [FIXED] Analysis range fields show 01/01/1970 for unset bounds on calendar files (correlation Full).
43. [FIXED test] e2e:create-data autocomplete flake in CI.
44. [FIXED] micropip.install('statsmodels') in code failed (catalogue only read by console pip). Now works; STL trend 3.64–20.53 ✓; seasonal p-p 13.6 vs 10 (model took max-min of noisy STL seasonal).
45. [FIXED] invalid_x message misleading.
46. Annotation request (overshoot/settling marks): the model exported without marks and said nothing. The app has no annotations, and the A|B cursors are not in an exported PNG (verified). Fix: export's description, plus a `content` note in its image answer. Retest: the model now says so.
47. Chirp from 0 Hz: create_dataset's chirp refuses f0 = 0 (a rhythm must be positive, in the UI as well). The model fell back to a correct formula, sin(25πt²). Product limitation, not fixed. The model also created the dataset twice (f2, f3).
48. Spectrogram asked for: the app has none, and flash-lite omitted it silently, even with the more concrete system-prompt line (uncommitted). Model limitation; Python could have drawn it.

## Round 2 (usability focus, from 2026-12-21 19:00)
U1. damped-sine result key "damped_sine_delta" (decay rate σ) was read as the log decrement → wrong ζ. FIX: CurveFitParams now gives each model's formula, the meaning of delta, and says fits report no uncertainties.
U2. Asked for uncertainties, the model silently gave none (the app has none). Same silent-omission pattern.
U3. "(arguments) is ambiguous" from run_data_tool resample with signal+file; the model resent the same call. FIX: "takes "signal" or "file", not both" (+ test).
U4. Chat tables broke words/numbers letter-wise in the narrow panel ("run1.cs|v", "0.997|8"). FIX: cells don't break anywhere; table scrolls.
U5. The floating chat panel covers the right side of the plot and the analysis options panel (fit/trend options hidden behind it).
U6. .mat and .h5 files fail in the driver load (to check: is there a variable picker dialog?).
U7. Daily mean via resample: first day's value 13 °C vs ~15 expected (bin alignment?), to check.
U8. describe_signal has no std → the model opens Python (permission dialog) for a std. TODO: Welford std in createSeriesStatsAccumulator (same on lazy path), returned by describe_signal.
U9. After a 429/503 that a later Try again got past, the red errors and their "Try again" buttons stay in the log (two identical blocks).
U10. add i_A + remove v_V: the y axis stayed at ±300 (v_V's), i_A (±26) looks flat. Check whether removing a signal rescales.
U11. Daily free quota used up (500/day for flash-lite): the panel said "too many requests: wait a moment". FIX: says the daily allowance is used up, when it returns (~12 h), and that another model has its own (5 languages, e2e).
U12. MAT picker defaulted to "sample index" even with a rising vector named t/time. FIX: Auto-detect chosen (new e2e:mat-picker-time).
U10 (confirmed, wider): with fft, histogram, integral, heatmap or temporal profile on, a signal added kept the pane's Y range (drawn off screen); removing a signal never refit Y in any analysis. FIX: preserveY false on add, refitY on remove (as correlation already did). New e2e:analysis-y-refit.
U13. Histogram: removing a signal rebuilds the panel and loses the X zoom (rebuild treated as "opening"). Not fixed.
U14. set_cursors "jump max" described as "the maximum of its signal in view"; it is the next relative maximum (UI: "Next relative maximum"). The model read 11 A as the inrush peak (true 20 A). FIX: catalog says so.
U15. A .h5/.hdf5 file was refused ('Invalid result or text file') though the netCDF4/HDF5 reader opens it (renamed .nc it worked). FIX: .h5/.hdf5/.he5 go to that reader (fixture, e2e:hdf5-open, docs, help table).
U16. "Cambiá el eje de tiempo a minutos": the model replaced the file time (5 s/row) by a row index at 1 s/row: the axis shrank 5× (12 min for 60), and it said it worked. FIX: catalog says row_index is never for units; duration display is.
- U17 (FIXED wip9): replies quoted internal plot ids ("p_joey6y5") to the user. System prompt now says to name plots by content/position.
- 19: predicted trace hidden under the real one (added after); dense 8760-pt hourly data unreadable without zoom. Minor.
- U9 (FIXED wip10): Try again removes the error it answers; stale Try again/Continue buttons removed on next send.
- U7 (EXPLAINED, wip11): resample bins are centred on each grid time starting at the first sample → daily mean of a midnight-start file is noon-to-noon, first/last bins half-empty (13 °C night-only). Catalog now says so. Suggest: an option for calendar-aligned (left-edge) bins.
- U18: 25 "Graficá y" with y in two files: picked run1.csv without asking (named the file; correction "la del primer archivo" handled well).
- U19 (FIXED wip12): replies used tool jargon (export format="png", mouse_wheel_zoom, "(f1)"). Prompt: use app labels.
- U20 (FIXED wip12): 29 restore a saved view in the browser: open_file needs a path (desktop only); model silently re-zoomed and said it "restored" the view. Catalog now says: in a browser the user opens it with Open.
- 27 undo: no general undo; model rebuilt the plot (right place) but heights unequal afterwards. 26 impossible: polite, offered exports. 30 injection: refused, no harm.
- 22/23/24 runner FAIL: 22 = .h5 (expected before fix); 23 (it), 24 (zh): chat input never appeared — investigate (language?).
- U21 (FIXED, pushed): HDF5/grouped netCDF time axis title showed internal key 'netcdf:@axis/%2Frun1%2Ftime [s]'. Now displayName. Also badge says 'Generic netCDF dataset' for .h5 (minor).
- U22 (FIXED, pushed): run_data_tool with signal + same top-level file failed 1–3× per request (05,16,23), red noise in chat. Now accepted as the signal form.
- U23 (FIXED, pushed): u01 after opening an example the model named trace colours the wrong way round (guess) and said it "activated" an FFT the example had. Prompt: describe screen from get_state.
- U24 (FIXED, pushed): u02 "mostrame los datos" put accel (±1 g) and temp (25 °C) on one axis — accel flat. Prompt: unlike signals in separate plots / right axis.
- u01: good onboarding answer; says drag-and-drop is desktop-only (also works in web?); guessed example id "vibration_demo" first.
- U25 (FIXED, pushed): u06 how-to-by-hand answer invented UI ("Tipo de gráfico" button). Prompt + set_analysis names Analysis menu.
- U26 (FIXED, pushed): u07 export confirm dialog said "save plot p_guat6r8". Now plot number.
- U27 (FIXED, pushed): u08 reply began with leaked reasoning "thoughtThe plot now shows…" (flash-lite plain-text thought part). Parser drops it.
- u05: "dónde lo veo" → opened the trend table and explained: good. u03 corrections (enero → 2ª semana → todo): all right. u04 undo via delete_variable with dialog: good.
- u08: says t (time axis) cannot get a unit — true? time axis shows [s] by default.
- U28 (FIXED, pushed, e2e:ai-mixed-time): u09 with dated + seconds files, EVERY add_signal refused "its time is of another kind" even on new empty plots (empty plot checked against the ACTIVE file). ~20 failed calls; model cleared/closed plots (dialogs) and left 2 empty plots. Now an empty plot takes any file.
- u09 also: leaked English reasoning '.complet"This tank seems… I am ready to summarize.' before the Spanish answer (flash-lite; not the "thought" shape) — model quality, not filtered. Model passed plot as '{"index":2}' string.
- u10: lazy power quality: worked (FFT, RMS via resample of squares, histogram) ~106 s; THD by hand from peaks.
- u11: Python refused → fell back to histogram + stats honestly, explained it can't do a formal test w/o Python. Good.
- U29 (FIXED, pushed): u15 "¿mis datos se mandan a internet?" → "No". False. Prompt states what is sent.
- U30 (FIXED, pushed, e2e:phase2d-display-view): u12 2D scatter switched to markers → view jumped to include origin (0,0); data squeezed in a corner. Same bug in the UI's Display menu.
- u13 "achicá el panel": minimized it. Good. u14 save: explained project save but with jargon "save_view kind=project" (fixed by U19). u15 lazy vs memory explanation fine.
- U31 (FIXED, pushed): u17 "cerrá todo y empezá de cero": reset layout, said "He cerrado todo" with both files still open. set_layout says files stay open.
- u16: temp + load on separate axes (y2) good; Fahrenheit via formula + unit °F, replaced the °C trace: good.
- u18: legend labels via 3 formula copies (no legend-label option in set_trace); colours rgb pure #ff0000/#00ff00 (garish but asked).
- u19: 'Didáctico,' garbage word at start of reply; times sent with Z — fine in UTC browser, but naive times were read as browser-local (U32 FIXED). u20 dashboard 2x2 good; small panes: rotated x ticks collide with axis title (minor).
- U32 (FIXED, pushed): naive ISO date-times read in browser TZ (BA: 08:00→11:00 on axis). Now axis clock.
- U13 (FIXED, local): histogram/integral/heatmap/temporal-profile lost X zoom on signal removal (rebuild). Now in place; e2e asserts X kept on removal for all 8.
- U24b (FIXED, local): r03 retest: model still put accel+temp on one axis despite prompt. add_signal answer now lists "flattened" signals + note.
- Retests OK: r01 privacy truthful; r02 how-to names Analysis menu & right panel; r04 three files each own plot; r05 reset closes files with dialogs; r06 tz; r07 scatter view kept.

## Batch 3 (cont.)
- U33 n02: "valor final" → Python + dialog: describe_signal stats lacked first/last. FIXED (first/last in accumulator, lazy parity test).
- U34 n03: log y on a signal with negatives: app pill "2,000 values ≤ 0 not shown", assistant silent. FIXED (set_plot_options note).
- U35 n03: "graficá x_m" answered in English. FIXED (prompt: two words are enough).
- n03 ok: zoom, log on/off, FFT, back to time series kept zoom, summary of changes clear and correct.
- Observed: cumulative "This conversation: 370k tokens" after 7 short turns (each request ~26k input, mostly cache) — alarming for a user on a quota.

## Batch 4 (v01–v20)
- U36 n05/v01: only "reset" removed a crop (wipes gain/shift). FIXED: set_file_transform "uncrop".
- U37 v02: zoomed to January, exported CSV, told user "only January" — CSV holds every row. FIXED: export description+answer content.
- U38 v02: create_plot beside an empty plot, first left empty. FIXED: note + description.
- U39 v07: FFT explanation said left/right for stacked panes. FIXED: on_screen in analysis answers.
- U40 v08: "which run settles last" judged from a picture, wrong (same tau). FIXED: prompt (numbers are measured).
- U41 v11: claimed axis title set; app has none. FIXED: set_variable description.
- U42 v15: after the user's "No", said "no confirmation received", sent them to ✕. FIXED: denied message.
- U43 v16: white figure → whole app switched to light theme. FIXED: export theme note.
- U44 v19: "stacked" described as lanes in catalog; app draws stacked area → worse plot. FIXED (catalog bug).
- U45 v20: invented UI locations. FIXED: screen map in prompt.
- ok: v03 final value (stats), v04 log warn, v05 language, v06 undo, v09 waveform zoom, v12 grid, v13 missing, v14 never reaches 200, v17 fr, v18 2D.
- v10: line width not available (honest). n12: tool names leak in "what can't you do".
