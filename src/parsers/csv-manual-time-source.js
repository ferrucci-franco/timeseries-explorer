// The time axis of a CSV when somebody says which column it is, instead of the
// file being asked (detectCsvTimeAxis): the user in the parsing options
// (src/ui/csv-parsing-preview-dialog.js), or the app that sent the file
// (csv-declared-format.js). Plain data, no DOM.
import { detectCsvTimeAxis, parseCsvNumber, parseCsvTimeValue } from './csv-time-detection.js';

export function unitTextFromDescription(description) {
    const text = String(description || '').trim();
    const bracketed = text.match(/^\[([^\]]+)\]$/);
    return bracketed ? bracketed[1].trim() : text;
}

export function makeIndexTimeSource() {
    return {
        ok: true,
        kind: 'index',
        mode: 'generated-index',
        strategy: 'generated-index',
        sourceIndexes: [],
        sourceHeaders: [],
        name: 'index',
        description: '[index]',
        confidence: 1,
        format: { generated: true },
        warnings: [],
    };
}

export function serializeTimeSource(timeSource) {
    return {
        ok: !!timeSource?.ok,
        kind: timeSource?.kind,
        mode: timeSource?.mode,
        strategy: timeSource?.strategy || null,
        sourceIndexes: Array.isArray(timeSource?.sourceIndexes) ? timeSource.sourceIndexes.slice() : [],
        sourceHeaders: Array.isArray(timeSource?.sourceHeaders) ? timeSource.sourceHeaders.slice() : [],
        name: timeSource?.name,
        description: timeSource?.description,
        confidence: timeSource?.confidence,
        format: { ...(timeSource?.format || {}) },
        warnings: Array.isArray(timeSource?.warnings) ? timeSource.warnings.slice() : [],
    };
}

export function headerName(parser, rawHeader, index) {
    return parser?._parseHeader?.(rawHeader, index)?.name || String(rawHeader || `column_${index + 1}`).trim() || `column_${index + 1}`;
}

export function applyHeaderNamesToTimeSource(timeSource, headers) {
    if (!timeSource?.ok || !Array.isArray(timeSource.sourceIndexes)) return timeSource;
    const namedIndexes = timeSource.sourceIndexes
        .map(index => ({ index, name: headers[index]?.name }))
        .filter(item => Number.isInteger(item.index) && item.name);
    // A unit set on the time column has to reach the time source even when the
    // column was not renamed, so this is decided before the early return below.
    const unit = unitTextFromDescription(headers[timeSource.sourceIndexes[0]]?.description);
    if (!namedIndexes.length && !unit) return timeSource;

    const next = serializeTimeSource(timeSource);
    if (namedIndexes.length) {
        next.sourceHeaders = namedIndexes.map(item => item.name);
        next.name = namedIndexes.map(item => item.name).join(' ') || next.name;
    }
    // Only for a numeric axis. A datetime one measures instants, not a quantity
    // with a unit, and its description is the marker the readers downstream key
    // off ('[datetime]').
    if (unit && timeSource.kind === 'numeric') next.description = `[${unit}]`;
    return next;
}

export function buildManualTimeSource(parser, rawHeaders, dataRows, delimiter, columnIndex, dateOrder, options = {}) {
    const decimalSeparator = options.decimalSeparator || 'auto';
    const customPattern = String(options.customPattern || '').trim();
    if (options.timeFormat === 'custom') {
        const name = headerName(parser, rawHeaders[columnIndex], columnIndex);
        if (!customPattern) return { ok: false, reason: 'Custom datetime pattern is empty.' };
        const alias = customPattern.toLowerCase().replace(/[\s_-]+/g, '');
        if (alias === 'excel' || alias === 'excelserial' || alias === 'excelserialdate') {
            const source = {
                ok: true,
                kind: 'datetime',
                mode: 'single',
                strategy: 'excel-serial',
                sourceIndexes: [columnIndex],
                sourceHeaders: [rawHeaders[columnIndex] || name],
                name,
                description: '[datetime]',
                confidence: 1,
                format: { pattern: 'Excel', dateOrder: 'YMD', hasTime: true, timezone: 'utc', excelSerial: true },
                warnings: [],
            };
            const validRows = dataRows.filter((row, index) =>
                Number.isFinite(parseCsvTimeValue(source, row, index, delimiter, { decimalSeparator }))
            ).length;
            if (!dataRows.length || validRows / dataRows.length < 0.8) {
                return { ok: false, reason: 'Selected column does not parse as Excel serial dates.' };
            }
            source.confidence = validRows / dataRows.length;
            return source;
        }
        if (alias === 'matlab' || alias === 'matlabdatenum') {
            const source = {
                ok: true,
                kind: 'datetime',
                mode: 'single',
                strategy: 'matlab-datenum',
                sourceIndexes: [columnIndex],
                sourceHeaders: [rawHeaders[columnIndex] || name],
                name,
                description: '[MATLAB datenum]',
                confidence: 1,
                format: { pattern: 'Matlab', dateOrder: 'YMD', hasTime: true, timezone: 'utc', matlabDatenum: true },
                warnings: [],
            };
            const validRows = dataRows.filter((row, index) =>
                Number.isFinite(parseCsvTimeValue(source, row, index, delimiter, { decimalSeparator }))
            ).length;
            if (!dataRows.length || validRows / dataRows.length < 0.8) {
                return { ok: false, reason: 'Selected column does not parse as MATLAB datenum values.' };
            }
            source.confidence = validRows / dataRows.length;
            return source;
        }
        const source = {
            ok: true,
            kind: 'datetime',
            mode: 'single',
            strategy: 'custom-format',
            sourceIndexes: [columnIndex],
            sourceHeaders: [rawHeaders[columnIndex] || name],
            name,
            description: '[datetime]',
            confidence: 1,
            format: { pattern: customPattern, hasTime: /[HhmsS]/.test(customPattern), timezone: 'floating' },
            warnings: [],
        };
        const validRows = dataRows.filter((row, index) =>
            Number.isFinite(parseCsvTimeValue(source, row, index, delimiter, { decimalSeparator }))
        ).length;
        const validRatio = dataRows.length ? validRows / dataRows.length : 0;
        const minValidRows = dataRows.length >= 3 ? 2 : 1;
        if (!dataRows.length || validRows < minValidRows || validRatio < 0.5) {
            return { ok: false, reason: 'Custom datetime pattern does not match the selected column.' };
        }
        source.confidence = validRatio;
        return source;
    }

    if (options.timeFormat === 'elapsed') {
        // Force the column to be read as plain elapsed numbers (e.g. seconds),
        // bypassing the datetime clock parser entirely. This is what lets an
        // `s.SSS` / large-second column work as elapsed time instead of anchoring
        // to year 2001 and rejecting seconds > 59 (design S4).
        const values = dataRows
            .map(row => String(row?.[columnIndex] ?? '').trim())
            .filter(Boolean)
            .slice(0, 80);
        const name = headerName(parser, rawHeaders[columnIndex], columnIndex);
        if (!values.length) return { ok: false, reason: 'Selected time column is empty.' };
        const numericRatio = values.filter(value => Number.isFinite(parseCsvNumber(value, delimiter, decimalSeparator))).length / values.length;
        if (numericRatio < 0.8) {
            return { ok: false, reason: 'Selected column is not numeric; cannot read it as elapsed numbers.' };
        }
        return {
            ok: true,
            kind: 'numeric',
            mode: 'single',
            strategy: 'numeric',
            sourceIndexes: [columnIndex],
            sourceHeaders: [rawHeaders[columnIndex] || name],
            name,
            description: `Numeric elapsed time from column "${name}"`,
            confidence: numericRatio,
            format: {},
            warnings: [],
        };
    }

    const detected = detectCsvTimeAxis(rawHeaders, dataRows, { delimiter, preferredDateOrder: dateOrder });
    if (detected?.ok && detected.sourceIndexes?.[0] === columnIndex) {
        const source = serializeTimeSource(detected);
        if (source.format && dateOrder && (source.strategy === 'slash-date' || source.strategy === 'dash-date' || source.strategy === 'dot-date')) {
            source.format.dateOrder = dateOrder;
        }
        return source;
    }

    const values = dataRows
        .map(row => String(row?.[columnIndex] ?? '').trim())
        .filter(Boolean)
        .slice(0, 80);
    const name = headerName(parser, rawHeaders[columnIndex], columnIndex);
    if (!values.length) return { ok: false, reason: 'Selected time column is empty.' };

    const numericRatio = values.filter(value => Number.isFinite(parseCsvNumber(value, delimiter, decimalSeparator))).length / values.length;
    if (numericRatio >= 0.8) {
        return {
            ok: true,
            kind: 'numeric',
            mode: 'single',
            strategy: 'numeric',
            sourceIndexes: [columnIndex],
            sourceHeaders: [rawHeaders[columnIndex] || name],
            name,
            description: `Numeric time from column "${name}"`,
            confidence: numericRatio,
            format: {},
            warnings: [],
        };
    }

    const isoRatio = values.filter(value => /^\d{4}-\d{1,2}-\d{1,2}(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?)?/.test(value)).length / values.length;
    if (isoRatio >= 0.8) {
        return {
            ok: true,
            kind: 'datetime',
            mode: 'single',
            strategy: 'iso-datetime',
            sourceIndexes: [columnIndex],
            sourceHeaders: [rawHeaders[columnIndex] || name],
            name,
            description: '[datetime]',
            confidence: isoRatio,
            format: { dateOrder: 'YMD', hasTime: true, timezone: 'floating', excelSerial: false },
            warnings: [],
        };
    }

    const slashRatio = values.filter(value => /^\d{1,4}\/\d{1,2}\/\d{1,4}(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:\s*[AP]M)?)?$/i.test(value)).length / values.length;
    if (slashRatio >= 0.8) {
        const meridiemRatio = values.filter(value => /[AP]M\s*$/i.test(value)).length / values.length;
        return {
            ok: true,
            kind: 'datetime',
            mode: 'single',
            strategy: 'slash-date',
            sourceIndexes: [columnIndex],
            sourceHeaders: [rawHeaders[columnIndex] || name],
            name,
            description: '[datetime]',
            confidence: slashRatio,
            format: { dateOrder: dateOrder || 'YMD', hasTime: true, hasMeridiem: meridiemRatio >= 0.5, timezone: 'floating', excelSerial: false },
            warnings: [],
        };
    }

    const dashRatio = values.filter(value => /^\d{1,4}-\d{1,2}-\d{1,4}(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:\s*[AP]M)?)?$/i.test(value)).length / values.length;
    if (dashRatio >= 0.8) {
        const meridiemRatio = values.filter(value => /[AP]M\s*$/i.test(value)).length / values.length;
        return {
            ok: true,
            kind: 'datetime',
            mode: 'single',
            strategy: 'dash-date',
            sourceIndexes: [columnIndex],
            sourceHeaders: [rawHeaders[columnIndex] || name],
            name,
            description: '[datetime]',
            confidence: dashRatio,
            format: { dateOrder: dateOrder || 'YMD', hasTime: true, hasMeridiem: meridiemRatio >= 0.5, timezone: 'floating', excelSerial: false, dashSeparator: true },
            warnings: [],
        };
    }

    const dotRatio = values.filter(value => /^\d{1,4}\.\d{1,2}\.\d{1,4}(?:[ T]\d{1,2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:\s*[AP]M)?)?$/i.test(value)).length / values.length;
    if (dotRatio >= 0.8) {
        const meridiemRatio = values.filter(value => /[AP]M\s*$/i.test(value)).length / values.length;
        return {
            ok: true,
            kind: 'datetime',
            mode: 'single',
            strategy: 'dot-date',
            sourceIndexes: [columnIndex],
            sourceHeaders: [rawHeaders[columnIndex] || name],
            name,
            description: '[datetime]',
            confidence: dotRatio,
            format: { dateOrder: dateOrder || 'DMY', hasTime: true, hasMeridiem: meridiemRatio >= 0.5, timezone: 'floating', excelSerial: false, dotSeparator: true },
            warnings: [],
        };
    }

    return { ok: false, reason: 'Selected time column does not parse as numeric time or a supported date.' };
}
