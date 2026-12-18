import assert from 'node:assert/strict';
import { clipInfiniteLine, clipZeroFieldLine, type AxisBounds } from '../src/engine/axisGeometry.ts';

const bounds: AxisBounds = { xMin: 0, xMax: 10, yMin: 0, yMax: 10 };

function matchesPoint(actual: { x: number; y: number }, expected: { x: number; y: number }) {
  return Math.abs(actual.x - expected.x) < 1e-8 && Math.abs(actual.y - expected.y) < 1e-8;
}

function sameSegment(actual: { start: { x: number; y: number }; end: { x: number; y: number } } | null, a: { x: number; y: number }, b: { x: number; y: number }) {
  assert.ok(actual, 'expected a clipped line segment');
  assert.ok(
    (matchesPoint(actual.start, a) && matchesPoint(actual.end, b))
      || (matchesPoint(actual.start, b) && matchesPoint(actual.end, a)),
    `expected endpoints (${a.x}, ${a.y}) and (${b.x}, ${b.y}), got (${actual.start.x}, ${actual.start.y}) and (${actual.end.x}, ${actual.end.y})`,
  );
}

const horizontal = clipInfiniteLine({ x: 3, y: 4 }, { x: 1, y: 0 }, bounds);
sameSegment(horizontal, { x: 0, y: 4 }, { x: 10, y: 4 });

const diagonal = clipInfiniteLine({ x: 5, y: 5 }, { x: 1, y: 1 }, bounds);
sameSegment(diagonal, { x: 0, y: 0 }, { x: 10, y: 10 });

const neutralAxis = clipZeroFieldLine((x, y) => x + 2 * y - 10, bounds);
sameSegment(neutralAxis, { x: 0, y: 5 }, { x: 10, y: 0 });

assert.equal(clipZeroFieldLine((x, y) => x + y + 1, bounds), null, 'a zero line outside the viewport should not render');
assert.equal(clipInfiniteLine({ x: 2, y: 3 }, { x: 0, y: 0 }, bounds), null, 'a zero direction is not a line');

console.log('Axis geometry checks passed.');
