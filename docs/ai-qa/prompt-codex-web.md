# Prompt de arranque: Codex, prueba web

Cómo prepararlo, con los comandos: [`paso-a-paso.md`](paso-a-paso.md),
"Prueba web". Codex se abre **en la carpeta del repositorio**, con
`GEMINI_API_KEY` en el entorno. Cambiar la tanda (`E01–E08`) según lo que se
quiera probar.

---

```text
Vas a probar el asistente de IA de Time Series Explorer en la versión web, haciendo de usuario real. No vas a modificar el repositorio.

Leé primero AGENTS.md, docs/ai-qa/README.md (secciones 1 a 4) y docs/ai-qa/escenarios.md.

Preparación:
1. Anotá el commit: git rev-parse --short HEAD.
2. Levantá la app con `npm run dev` (si falta, `npm ci` antes) y abrí la dirección que imprime Vite.
3. Maneja el navegador con Playwright (Chromium, con ventana visible así el dueño puede mirar). Guardá tus scripts, capturas y transcripciones en qa-local/ (git la ignora).
4. Abrí el chat de IA (botón ✦ de la barra de arriba → Chatear aquí). Proveedor: Google (Gemini), el modelo que viene por defecto, "Mi clave es de la capa gratis" marcado, y en "Qué puede ver" el nivel más amplio. La clave está en la variable de entorno GEMINI_API_KEY: escribila en el campo sin imprimirla nunca, ni en la consola, ni en capturas, ni en archivos.

Para cada escenario de la tanda E01–E08:
- Prepará lo que pide "Preparación" usando la interfaz como una persona (botones de ejemplos, botón de abrir archivo). No llames funciones internas de la app ni modifiques su estado desde la consola.
- Escribí el pedido en el chat, esperá a que termine, y si pregunta algo, contestá como un usuario razonable. Si aparece un diálogo de confirmación, aceptalo como lo haría el usuario.
- Juzgá el resultado con "Verificar": mirá la app (capturas) y el registro 📋 del panel con las llamadas a herramientas.
- Si la cuota gratuita de Gemini se agota, esperá lo que diga el panel y seguí; no lo reportes salvo que la app lo maneje mal.

Por cada problema, un issue de GitHub según docs/ai-qa/README.md sección 4, con la plantilla .github/ISSUE_TEMPLATE/ai-qa.md y las etiquetas ai-qa,codex,web. Antes de crearlo, buscá uno abierto con la etiqueta ai-qa que ya lo cubra y, si existe, comentá ahí. Cada issue o comentario termina con "— Reportado por Codex (prueba web, commit <sha>)".

Al final, respondeme con una tabla: escenario, resultado (bien / con problemas / no se pudo probar), y los issues creados o comentados con su enlace.
```
