// The label that follows the pointer over the Repeated bars and the NaN/Inf
// strip (src/ui/pointer-label.js) stays inside the window: beside the pointer
// where it fits, on the other side where it does not.
import assert from 'node:assert/strict';
import { pointerLabelPosition } from '../src/ui/pointer-label.js';

const view = { viewportWidth: 1000, viewportHeight: 600, gap: 12, margin: 6 };

// Room on the right and below: right of and below the pointer.
assert.deepEqual(pointerLabelPosition({ ...view, x: 100, y: 100, width: 200, height: 40 }), { left: 112, top: 112 });

// A plot at the window's right edge: the label goes to the pointer's left,
// whole (the bug: it always went right, half off screen).
{
    const p = pointerLabelPosition({ ...view, x: 950, y: 100, width: 200, height: 40 });
    assert.equal(p.left, 950 - 12 - 200, 'no room on the right: to the left of the pointer');
    assert.ok(p.left + 200 <= 1000 - 6, 'and whole inside the window');
}

// Near the bottom: above the pointer.
assert.equal(pointerLabelPosition({ ...view, x: 100, y: 580, width: 200, height: 40 }).top, 580 - 12 - 40);

// Neither side has room (a label nearly as wide as the window): held inside.
{
    const p = pointerLabelPosition({ ...view, x: 500, y: 100, width: 900, height: 40 });
    assert.ok(p.left >= 6 && p.left + 900 <= 994, `held inside the window (${p.left})`);
}
// Wider than the window: from the left margin.
assert.equal(pointerLabelPosition({ ...view, x: 500, y: 100, width: 1200, height: 40 }).left, 6);

// Near the left edge with room on the right: stays right of the pointer.
assert.equal(pointerLabelPosition({ ...view, x: 2, y: 100, width: 200, height: 40 }).left, 14);

// An unknown viewport (zero): placed beside the pointer, nothing clamped but the margin.
assert.deepEqual(pointerLabelPosition({ x: 950, y: 100, width: 200, height: 40, viewportWidth: 0, viewportHeight: 0 }), { left: 962, top: 112 });

console.log('pointer label: placed where it fits, inside the window');
