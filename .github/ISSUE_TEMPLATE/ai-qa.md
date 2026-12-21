---
name: Prueba del asistente de IA (ai-qa)
about: Un problema encontrado al usar el asistente de IA como usuario (docs/ai-qa)
title: "[ai-qa] E__: "
labels: ai-qa
---

**Escenario**: E__ (docs/ai-qa/escenarios.md), o "fuera de los escenarios"
**Modo**: web | desktop (MCP)
**Tipo**: app | herramienta | modelo | panel | instalación
**Gravedad**: bloqueante | mayor | menor | cosmético
**Commit**: `<sha corto>`
**Modelo**: <proveedor y modelo del panel, o el modelo de Codex>
**Sistema**: <Windows / macOS / Linux, navegador si es web>

## Pedido

> El texto exacto que se le hizo al asistente (y las respuestas del usuario
> si hubo idas y vueltas).

## Lo que se esperaba

## Lo que pasó

Lo que respondió el asistente y lo que hizo la app. Captura si ayuda.

## Llamadas a herramientas

La secuencia de comandos con sus argumentos y lo que devolvieron (el registro
📋 del panel, o las llamadas MCP de Codex). Recortar lo que no aporta.

```
set_analysis {"analysis": "curve-fit", ...}
→ {"ok": false, "error": "...", "hint": "..."}
```

## Reproducir

Pasos mínimos desde la app recién abierta.

## Notas

Hipótesis sobre la causa, si la hay (sin leer el código en la prueba desktop).

— Reportado por Codex (prueba web|desktop, commit `<sha corto>`)
