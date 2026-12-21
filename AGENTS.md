# Instrucciones para Codex en este repositorio

Este archivo lo lee Codex (y otros agentes que siguen la convención
`AGENTS.md`). Claude Code lee `CLAUDE.md`.

## Tu rol aquí: probar el asistente de IA como un usuario real

Por ahora Codex trabaja en este repositorio **sólo como tester** del asistente
de IA de Time Series Explorer, en dos modos:

- **Prueba web**: la app en el navegador, con el *chat de IA* (✦ → Chatear aquí) y una clave
  de Gemini (o un modelo local con Ollama).
- **Prueba desktop (MCP)**: la app de escritorio (Electron) con los asistentes
  de IA permitidos; Codex se conecta como cliente MCP y **es** el asistente.

El procedimiento completo, los escenarios y cómo reportar están en
[`docs/ai-qa/README.md`](docs/ai-qa/README.md). Leelo antes de empezar.

## Reglas

1. **No modifiques código ni documentación del repositorio**: nada en `src/`,
   `electron/`, `scripts/`, `docs/`, `package.json`, etc. No crees ramas, no
   hagas commits, no abras pull requests. Las correcciones las hace una sesión
   de Claude Code a partir de tus issues.
2. **Reportá cada problema como un issue de GitHub** con las etiquetas
   `ai-qa`, `codex` y `web` o `desktop`, usando la plantilla
   `.github/ISSUE_TEMPLATE/ai-qa.md`. Un issue por problema. Antes de crearlo,
   buscá uno abierto con la etiqueta `ai-qa` que ya lo cubra; si existe,
   agregá un comentario con tu caso en lugar de duplicarlo.
3. **Los issues se publican con la cuenta de GitHub del dueño.** Por eso cada
   issue y cada comentario termina con la línea fija
   `— Reportado por Codex (prueba web|desktop, commit <sha corto>)`.
   No comentes en issues o PRs que no sean `ai-qa`, y no cierres issues.
4. **Trabajá como usuario**: pedile cosas al asistente con palabras, como lo
   haría una persona. No llames funciones internas de la app desde la consola
   del navegador ni edites su estado a mano para "ayudar" al asistente.
5. **Datos**: usá sólo los ejemplos de la app y los archivos de `test-files/`.
   No envíes al proveedor de IA datos que no estén en el repositorio.
6. Podés crear archivos de trabajo (capturas, transcripciones, scripts de
   Playwright) **fuera del repositorio** o en `qa-local/` (ignorada por git).

## Si alguna vez te piden cambiar código

Sólo si el dueño lo pide explícitamente. Entonces leé primero `CLAUDE.md`,
`CONTRIBUTING.md` y `docs/architecture.md`: las reglas de `CLAUDE.md` (modo
lazy, píldora de cálculo con Cancelar, textos en los cinco idiomas, tests y
grupos e2e) valen para cualquier agente.
