/**
 * Geometry-only helpers for drawing finite analysis axes around a section.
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

/**
 * Make a finite axis through `point`, covering the section's full projection
 * on the axis direction, plus the requested extension at both ends.
 */
export function extendAxisThroughPoints(
  point: Point,
  direction: Point,
  sectionPoints: Point[],
  extension: number,
): AxisSegment | null {
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)
    || !Number.isFinite(direction.x) || !Number.isFinite(direction.y)
    || !Number.isFinite(extension) || extension < 0 || sectionPoints.length === 0) return null;

  const directionLength = Math.hypot(direction.x, direction.y);
  if (directionLength === 0) return null;
  const unit = { x: direction.x / directionLength, y: direction.y / directionLength };

  let minProjection = Infinity;
  let maxProjection = -Infinity;
  for (const sectionPoint of sectionPoints) {
    if (!Number.isFinite(sectionPoint.x) || !Number.isFinite(sectionPoint.y)) continue;
    const projection = (sectionPoint.x - point.x) * unit.x + (sectionPoint.y - point.y) * unit.y;
    minProjection = Math.min(minProjection, projection);
    maxProjection = Math.max(maxProjection, projection);
  }
  if (!Number.isFinite(minProjection) || !Number.isFinite(maxProjection)) return null;

  return {
    start: {
      x: point.x + unit.x * (minProjection - extension),
      y: point.y + unit.y * (minProjection - extension),
    },
    end: {
      x: point.x + unit.x * (maxProjection + extension),
      y: point.y + unit.y * (maxProjection + extension),
    },
  };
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
 * Find the zero-stress axis for a linear field and extend it over the section
 * projection, with a finite margin at both ends.
 * The field receives coordinates relative to `origin` (typically the centroid).
 */
export function zeroFieldAxisThroughPoints(
  field: (x: number, y: number) => number,
  origin: Point,
  sectionPoints: Point[],
  extension: number,
): AxisSegment | null {
  if (!Number.isFinite(origin.x) || !Number.isFinite(origin.y)) return null;
  const valueAtOrigin = field(0, 0);
  const gradientX = field(1, 0) - valueAtOrigin;
  const gradientY = field(0, 1) - valueAtOrigin;
  if (!Number.isFinite(valueAtOrigin) || !Number.isFinite(gradientX) || !Number.isFinite(gradientY)) return null;

  // Normalize first so both very small and very large stress values remain safe.
  const gradientScale = Math.max(Math.abs(gradientX), Math.abs(gradientY));
  if (gradientScale === 0) return null; // uniform stress has no neutral axis
  const normalX = gradientX / gradientScale;
  const normalY = gradientY / gradientScale;
  const constant = valueAtOrigin / gradientScale;
  const normalLengthSquared = normalX * normalX + normalY * normalY;
  const relativeX = -constant * normalX / normalLengthSquared;
  const relativeY = -constant * normalY / normalLengthSquared;
  const point = { x: origin.x + relativeX, y: origin.y + relativeY };
  const direction = { x: -normalY, y: normalX };

  return extendAxisThroughPoints(point, direction, sectionPoints, extension);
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
