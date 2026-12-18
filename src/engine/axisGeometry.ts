/**
 * Small, geometry-only helpers for drawing analysis axes in a finite viewport.
 * These functions do not modify section properties or engineering calculations.
 */

import type { Point } from './types';

export interface AxisBounds {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export interface AxisSegment {
  start: Point;
  end: Point;
}

/** Clip an infinite line, represented by a point and direction, to a rectangle. */
export function clipInfiniteLine(point: Point, direction: Point, bounds: AxisBounds): AxisSegment | null {
  if (!isValidBounds(bounds)
    || !Number.isFinite(point.x) || !Number.isFinite(point.y)
    || !Number.isFinite(direction.x) || !Number.isFinite(direction.y)
    || (direction.x === 0 && direction.y === 0)) return null;

  const scale = Math.max(
    1,
    Math.abs(bounds.xMin), Math.abs(bounds.xMax),
    Math.abs(bounds.yMin), Math.abs(bounds.yMax),
    bounds.xMax - bounds.xMin, bounds.yMax - bounds.yMin,
  );
  const tolerance = scale * 1e-10;
  const intersections: Point[] = [];
  const addIfOnBounds = (candidate: Point) => {
    if (candidate.x < bounds.xMin - tolerance || candidate.x > bounds.xMax + tolerance
      || candidate.y < bounds.yMin - tolerance || candidate.y > bounds.yMax + tolerance) return;
    const clamped = {
      x: Math.max(bounds.xMin, Math.min(bounds.xMax, candidate.x)),
      y: Math.max(bounds.yMin, Math.min(bounds.yMax, candidate.y)),
    };
    if (!intersections.some(existing => Math.hypot(existing.x - clamped.x, existing.y - clamped.y) <= tolerance)) {
      intersections.push(clamped);
    }
  };

  if (direction.x !== 0) {
    for (const x of [bounds.xMin, bounds.xMax]) {
      const t = (x - point.x) / direction.x;
      addIfOnBounds({ x, y: point.y + t * direction.y });
    }
  }
  if (direction.y !== 0) {
    for (const y of [bounds.yMin, bounds.yMax]) {
      const t = (y - point.y) / direction.y;
      addIfOnBounds({ x: point.x + t * direction.x, y });
    }
  }

  return farthestPair(intersections, tolerance);
}

/**
 * Find where a linear zero-field (for example, stress = 0) crosses the viewport.
 * Since the field is linear, edge interpolation gives the exact line endpoints.
 */
export function clipZeroFieldLine(
  field: (x: number, y: number) => number,
  bounds: AxisBounds,
): AxisSegment | null {
  if (!isValidBounds(bounds)) return null;

  const corners: Point[] = [
    { x: bounds.xMin, y: bounds.yMin },
    { x: bounds.xMax, y: bounds.yMin },
    { x: bounds.xMax, y: bounds.yMax },
    { x: bounds.xMin, y: bounds.yMax },
  ];
  const values = corners.map(point => field(point.x, point.y));
  if (values.some(value => !Number.isFinite(value))) return null;

  const magnitude = Math.max(...values.map(Math.abs));
  if (magnitude === 0) return null;
  const stressTolerance = magnitude * 1e-10;
  const coordinateScale = Math.max(
    1,
    Math.abs(bounds.xMin), Math.abs(bounds.xMax),
    Math.abs(bounds.yMin), Math.abs(bounds.yMax),
    bounds.xMax - bounds.xMin, bounds.yMax - bounds.yMin,
  );
  const pointTolerance = coordinateScale * 1e-10;
  const intersections: Point[] = [];
  const addUnique = (point: Point) => {
    if (!intersections.some(existing => Math.hypot(existing.x - point.x, existing.y - point.y) <= pointTolerance)) {
      intersections.push(point);
    }
  };

  for (let i = 0; i < corners.length; i += 1) {
    const next = (i + 1) % corners.length;
    const a = corners[i];
    const b = corners[next];
    const valueA = values[i];
    const valueB = values[next];

    if (Math.abs(valueA) <= stressTolerance) addUnique(a);
    if (Math.abs(valueB) <= stressTolerance) addUnique(b);
    if ((valueA < -stressTolerance && valueB > stressTolerance)
      || (valueA > stressTolerance && valueB < -stressTolerance)) {
      const t = valueA / (valueA - valueB);
      addUnique({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
    }
  }

  return farthestPair(intersections, pointTolerance);
}

function farthestPair(points: Point[], minimumDistance: number): AxisSegment | null {
  if (points.length < 2) return null;
  let bestStart = points[0];
  let bestEnd = points[1];
  let bestDistance = Math.hypot(bestEnd.x - bestStart.x, bestEnd.y - bestStart.y);

  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const distance = Math.hypot(points[j].x - points[i].x, points[j].y - points[i].y);
      if (distance > bestDistance) {
        bestStart = points[i];
        bestEnd = points[j];
        bestDistance = distance;
      }
    }
  }

  return bestDistance > minimumDistance ? { start: bestStart, end: bestEnd } : null;
}

function isValidBounds(bounds: AxisBounds): boolean {
  return Number.isFinite(bounds.xMin) && Number.isFinite(bounds.xMax)
    && Number.isFinite(bounds.yMin) && Number.isFinite(bounds.yMax)
    && bounds.xMin <= bounds.xMax && bounds.yMin <= bounds.yMax;
}
