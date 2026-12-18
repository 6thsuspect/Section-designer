import assert from 'node:assert/strict';
import {
  clipInfiniteLine,
  extendAxisThroughPoints,
  zeroFieldAxisThroughPoints,
  type AxisBounds,
} from '../src/engine/axisGeometry.ts';

const bounds: AxisBounds = { xMin: 0, xMax: 10, yMin: 0, yMax: 10 };
const sectionPoints = [
  { x: 0, y: 0 },
  { x: 10, y: 0 },
  { x: 10, y: 10 },
  { x: 0, y: 10 },
];

function matchesPoint(actual: { x: number; y: number }, expected: { x: number; y: number }) {
  return Math.abs(actual.x - expected.x) < 1e-8 && Math.abs(actual.y - expected.y) < 1e-8;
}

function sameSegment(actual: { start: { x: number; y: number }; end: { x: number; y: number } } | null, a: { x: number; y: number }, b: { x: number; y: number }) {
  assert.ok(actual, 'expected a line segment');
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

const finiteHorizontal = extendAxisThroughPoints({ x: 5, y: 4 }, { x: 1, y: 0 }, sectionPoints, 2);
sameSegment(finiteHorizontal, { x: -2, y: 4 }, { x: 12, y: 4 });

const finiteDiagonal = extendAxisThroughPoints(
  { x: 0, y: 0 },
  { x: 1, y: 1 },
  [{ x: 0, y: 0 }, { x: 10, y: 10 }],
  2,
);
sameSegment(finiteDiagonal, { x: -Math.SQRT2, y: -Math.SQRT2 }, { x: 10 + Math.SQRT2, y: 10 + Math.SQRT2 });

const neutralAxis = zeroFieldAxisThroughPoints((x, y) => x + 2 * y - 10, { x: 0, y: 0 }, sectionPoints, 2);
assert.ok(neutralAxis, 'zero-stress axis should be derived');
const neutralDirection = { x: -2 / Math.sqrt(5), y: 1 / Math.sqrt(5) };
const projection = (p: { x: number; y: number }) => (p.x - 2) * neutralDirection.x + (p.y - 4) * neutralDirection.y;
assert.ok(Math.abs(projection(neutralAxis.start) - (-4 * Math.sqrt(5) - 2)) < 1e-8);
assert.ok(Math.abs(projection(neutralAxis.end) - (2 * Math.sqrt(5) + 2)) < 1e-8);
assert.ok(Math.abs(neutralAxis.start.x + 2 * neutralAxis.start.y - 10) < 1e-8);
assert.ok(Math.abs(neutralAxis.end.x + 2 * neutralAxis.end.y - 10) < 1e-8);

assert.equal(
  zeroFieldAxisThroughPoints(() => 5, { x: 0, y: 0 }, sectionPoints, 2),
  null,
  'uniform axial stress has no neutral axis',
);
assert.equal(clipInfiniteLine({ x: 2, y: 3 }, { x: 0, y: 0 }, bounds), null, 'a zero direction is not a line');

console.log('Axis geometry checks passed.');
