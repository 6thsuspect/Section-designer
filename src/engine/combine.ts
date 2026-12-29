import * as polygonClippingModule from 'polygon-clipping';
import type { MultiPolygon, Pair, Polygon } from 'polygon-clipping';
import type { Point, SectionComponent } from './types';
import { computeComponentProps } from './geometry';

/**
 * Combine Shapes / Uncombine.
 *
 * Combining merges the material regions of several connected/overlapping
 * components into one `custom-shape` whose `points` form a single continuous
 * closed coordinate boundary:
 *   - additive regions are boolean-unioned, so overlaps are counted once;
 *   - interior voids (e.g. a box built from four plates) are joined to the
 *     outer boundary by a zero-width "keyhole" bridge, so the coordinate list
 *     is still one closed loop and the shoelace/Green's-theorem properties
 *     equal outer − void exactly;
 *   - subtractive members (bolt-hole deductions, cut-outs) are removed from
 *     the material by boolean difference ("Remove Overlapping Portion"), so
 *     only the actual remaining material is kept. Only the overlapping part
 *     is removed; cut-out area outside the material is ignored. If a cut-out
 *     splits the section, every remaining piece is joined by zero-width
 *     bridges so the coordinates still form one continuous closed loop.
 *
 * Source members are stored on the combined shape. Grouped STRETCH rebuilds
 * the material and source snapshot together; Uncombine restores these latest
 * members in the current parent pose (untouched groups still restore exactly).
 */

type ClipApi = {
  union: (geom: Polygon | MultiPolygon, ...geoms: (Polygon | MultiPolygon)[]) => MultiPolygon;
  difference: (geom: Polygon | MultiPolygon, ...geoms: (Polygon | MultiPolygon)[]) => MultiPolygon;
};
const clipModule = polygonClippingModule as unknown as ClipApi & { default?: ClipApi };
const clip: ClipApi = clipModule.default ?? clipModule;

/** Segments used to represent true curves (circle/ellipse) when combining. */
export const CURVE_SEGMENTS = 256;
const DEG = Math.PI / 180;

function rotateAbout(p: Point, degrees: number, origin: Point): Point {
  if (!degrees) return p;
  const c = Math.cos(degrees * DEG);
  const s = Math.sin(degrees * DEG);
  const dx = p.x - origin.x;
  const dy = p.y - origin.y;
  return { x: origin.x + dx * c - dy * s, y: origin.y + dx * s + dy * c };
}

function rectRing(w: number, h: number, pos: Point, rot: number): Point[] {
  const hw = w / 2;
  const hh = h / 2;
  return [
    { x: pos.x - hw, y: pos.y - hh },
    { x: pos.x + hw, y: pos.y - hh },
    { x: pos.x + hw, y: pos.y + hh },
    { x: pos.x - hw, y: pos.y + hh },
  ].map(p => rotateAbout(p, rot, pos));
}

function ellipseRing(a: number, b: number, pos: Point, rot: number): Point[] {
  const ring: Point[] = [];
  for (let i = 0; i < CURVE_SEGMENTS; i++) {
    const t = (2 * Math.PI * i) / CURVE_SEGMENTS;
    ring.push(rotateAbout({ x: pos.x + a * Math.cos(t), y: pos.y + b * Math.sin(t) }, rot, pos));
  }
  return ring;
}

export function signedArea(ring: Point[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

function oriented(ring: Point[], ccw: boolean): Point[] {
  return (signedArea(ring) > 0) === ccw ? ring : [...ring].reverse();
}

/** Material region of a component as polygons of [outer, ...holes] rings (world coords). */
export function componentRegion(comp: SectionComponent): Point[][][] {
  const g = comp.geometry;
  const pos = comp.position;
  const rot = comp.rotation;
  let rings: Point[][];
  switch (comp.type) {
    case 'circle':
      rings = [ellipseRing(g.radius ?? 0, g.radius ?? 0, pos, 0)];
      break;
    case 'hollow-circle':
      rings = [ellipseRing(g.outerRadius ?? 0, g.outerRadius ?? 0, pos, 0)];
      if ((g.innerRadius ?? 0) > 0) rings.push(ellipseRing(g.innerRadius ?? 0, g.innerRadius ?? 0, pos, 0));
      break;
    case 'ellipse':
      rings = [ellipseRing((g.majorAxis ?? 200) / 2, (g.minorAxis ?? 100) / 2, pos, rot)];
      break;
    case 'box': {
      const w = g.width ?? 200;
      const h = g.height ?? 300;
      const t = g.wallThickness ?? 10;
      rings = [rectRing(w, h, pos, rot)];
      if (w - 2 * t > 0 && h - 2 * t > 0) rings.push(rectRing(w - 2 * t, h - 2 * t, pos, rot));
      break;
    }
    case 'hollow-rectangle': {
      rings = [rectRing(g.width ?? 200, g.height ?? 300, pos, rot)];
      const iw = g.innerWidth ?? 180;
      const ih = g.innerHeight ?? 280;
      if (iw > 0 && ih > 0) rings.push(rectRing(iw, ih, pos, rot));
      break;
    }
    default: {
      // Previously combined shapes carry exact rings (outers + voids).
      const stored = componentRenderRings(comp);
      if (stored) return groupRings(stored);
      rings = [computeComponentProps(comp).outline];
    }
  }
  const valid = rings.filter(r => r.length >= 3).map((r, i) => oriented(r, i === 0));
  return valid.length > 0 ? [valid] : [];
}

/**
 * Group a flat ring list (outers CCW, voids CW) into polygons, assigning each
 * void to the smallest outer ring that contains it.
 */
export function groupRings(rings: Point[][]): Point[][][] {
  const outers = rings.filter(r => signedArea(r) > 0);
  const holes = rings.filter(r => signedArea(r) < 0);
  const polygons = outers.map(outer => [outer]);
  for (const hole of holes) {
    const probe = hole[0];
    let bestIndex = -1;
    let bestArea = Infinity;
    outers.forEach((outer, index) => {
      const area = signedArea(outer);
      if (area < bestArea && pointInRing(probe, outer)) {
        bestArea = area;
        bestIndex = index;
      }
    });
    if (bestIndex >= 0) polygons[bestIndex].push(hole);
  }
  return polygons;
}

function pointInRing(point: Point, ring: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if ((a.y > point.y) !== (b.y > point.y)
      && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function toClip(rings: Point[][]): Polygon {
  return rings.map(ring => {
    const pairs: Pair[] = ring.map(p => [p.x, p.y]);
    pairs.push([ring[0].x, ring[0].y]);
    return pairs;
  });
}

function fromClipRing(ring: Pair[]): Point[] {
  const pts = ring.map(([x, y]) => ({ x, y }));
  if (pts.length > 1) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    if (Math.abs(a.x - b.x) < 1e-12 && Math.abs(a.y - b.y) < 1e-12) pts.pop();
  }
  return removeCollinear(pts);
}

function removeCollinear(ring: Point[]): Point[] {
  let pts = ring;
  let changed = true;
  while (changed && pts.length > 3) {
    changed = false;
    const out: Point[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i - 1 + pts.length) % pts.length];
      const b = pts[i];
      const c = pts[(i + 1) % pts.length];
      const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
      const scale = Math.hypot(b.x - a.x, b.y - a.y) * Math.hypot(c.x - b.x, c.y - b.y);
      const duplicate = Math.hypot(b.x - a.x, b.y - a.y) < 1e-12;
      if (duplicate || Math.abs(cross) <= 1e-12 * Math.max(scale, 1e-30)) {
        changed = true;
        continue;
      }
      out.push(b);
    }
    pts = out;
  }
  return pts;
}

function segmentsCross(p1: Point, p2: Point, p3: Point, p4: Point): boolean {
  const d = (a: Point, b: Point, c: Point) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function bridgeIsClear(a: Point, b: Point, rings: Point[][]): boolean {
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      if (segmentsCross(a, b, p, q)) return false;
    }
  }
  return true;
}

/**
 * Join every ring (outers CCW, voids CW) into one continuous closed loop with
 * zero-width bridges. Bridge edges are traversed once in each direction, so
 * they cancel in the shoelace/Green's-theorem integrals and the loop's area
 * and inertia equal Σ outers − Σ voids exactly.
 */
export function keyholeAll(rings: Point[][]): Point[] {
  if (rings.length === 0) return [];
  const sorted = [...rings].sort((a, b) => signedArea(b) - signedArea(a)); // largest outer first
  return keyholeRings(sorted[0], sorted.slice(1));
}

/**
 * Join voids (and further outer pieces) to the first ring with zero-width
 * bridges, producing one continuous closed coordinate loop.
 */
export function keyholeRings(outer: Point[], holes: Point[][]): Point[] {
  let merged = [...outer];
  const remaining = holes.map(h => [...h]);
  while (remaining.length > 0) {
    let best: { hi: number; hj: number; oi: number; d: number } | null = null;
    for (let hi = 0; hi < remaining.length; hi++) {
      const hole = remaining[hi];
      for (let hj = 0; hj < hole.length; hj++) {
        for (let oi = 0; oi < merged.length; oi++) {
          const d = Math.hypot(hole[hj].x - merged[oi].x, hole[hj].y - merged[oi].y);
          if (best && d >= best.d) continue;
          if (bridgeIsClear(merged[oi], hole[hj], [merged, ...remaining])) best = { hi, hj, oi, d };
        }
      }
    }
    if (!best) break; // should not happen for valid polygon-with-holes
    const hole = remaining[best.hi];
    const loop = [...hole.slice(best.hj), ...hole.slice(0, best.hj), hole[best.hj]];
    merged = [
      ...merged.slice(0, best.oi + 1),
      ...loop,
      merged[best.oi],
      ...merged.slice(best.oi + 1),
    ];
    remaining.splice(best.hi, 1);
  }
  return merged;
}

/** Exact rings (outer + voids) of a combined shape in world coordinates. */
export function componentRenderRings(comp: SectionComponent): Point[][] | null {
  const rings = comp.geometry.rings;
  if (!rings || rings.length === 0) return null;
  return rings.map(ring => ring.map(p => rotateAbout(
    { x: p.x + comp.position.x, y: p.y + comp.position.y },
    comp.rotation,
    comp.position,
  )));
}

function regionCentroid(rings: Point[][]): Point {
  // Compute the area-weighted centroid of all rings. Using the raw rings
  // (rather than the keyholed polygon) avoids skew from the zero-width
  // bridges that join disconnected pieces into a single boundary.
  let totalArea = 0;
  let sumAx = 0, sumAy = 0;
  for (const ring of rings) {
    let a = 0, cx = 0, cy = 0;
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % n];
      const cross = p.x * q.y - q.x * p.y;
      a += cross;
      cx += (p.x + q.x) * cross;
      cy += (p.y + q.y) * cross;
    }
    a /= 2;
    if (Math.abs(a) < 1e-18) continue;
    const c = { x: cx / (6 * a), y: cy / (6 * a) };
    totalArea += a;
    sumAx += a * c.x;
    sumAy += a * c.y;
  }
  return Math.abs(totalArea) < 1e-18 ? rings[0][0] : { x: sumAx / totalArea, y: sumAy / totalArea };
}

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** All components that belong to a selection (plates bring their deductions). */
export function combineMembers(components: SectionComponent[], selectedIds: string[]): SectionComponent[] {
  const ids = new Set(selectedIds);
  for (const component of components) {
    if (component.parentId && ids.has(component.parentId)
      && (component.associationKind === 'bolt-deduction' || component.associationKind === 'combined-cutout')) {
      ids.add(component.id);
    }
  }
  return components.filter(component => ids.has(component.id));
}

export type CombineOutcome =
  | { ok: true; components: SectionComponent[]; combinedId: string; report: OverlapRemovalReport }
  | { ok: false; error: string };

export function combineComponents(
  components: SectionComponent[],
  selectedIds: string[],
  combinedId: string,
  name?: string,
): CombineOutcome {
  const members = combineMembers(components, selectedIds);
  const additive = members.filter(member => member.operation === 'add');
  const subtractive = members.filter(member => member.operation === 'subtract');
  if (members.length < 2 || additive.length === 0) {
    return { ok: false, error: 'Select at least two shapes (including at least one additive shape) to combine.' };
  }
  if (members.some(member => !member.visible)) {
    return { ok: false, error: 'Hidden shapes cannot be combined. Show them first or remove them from the selection.' };
  }
  const materials = new Set(additive.map(member => member.materialId));
  if (materials.size > 1) {
    return { ok: false, error: 'Shapes with different materials cannot be combined into one section.' };
  }

  // Use synchronized additive source plates for nested unions to avoid
  // roundoff from re-expanding centroid-relative display outlines.
  const allAdditive = (c: SectionComponent): boolean => c.operation === 'add' && (!c.combinedFrom || c.combinedFrom.every(allAdditive));
  const materialRegions = (c: SectionComponent): Polygon[] => c.combinedFrom && c.combinedSourceFrame && allAdditive(c)
    ? combinedMembersInWorld(c).flatMap(materialRegions)
    : componentRegion(c).map(toClip);
  let regions: Polygon[];
  try { regions = additive.flatMap(materialRegions); }
  catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
  if (regions.length === 0) return { ok: false, error: 'The selected shapes have no area to combine.' };
  let union: MultiPolygon;
  try {
    union = clip.union(regions[0], ...regions.slice(1));
  } catch {
    return { ok: false, error: 'The boolean union failed for the selected geometry.' };
  }
  if (union.length === 0) return { ok: false, error: 'The selected shapes have no area to combine.' };
  // Disconnected additive shapes are allowed: the combined section stores all
  // source members in `combinedFrom` and the union's rings in `geometry.rings`.
  // Properties are computed per-ring so disconnected pieces contribute correctly.

  const removal = removeOverlaps(union, subtractive);
  if (!removal.ok) return removal;
  const rings = removal.rings;
  const center = regionCentroid(rings);
  const relative = (p: Point) => ({ x: p.x - center.x, y: p.y - center.y });

  const firstIndex = components.findIndex(component => members.includes(component));
  const memberIds = new Set(members.map(member => member.id));
  const combinedCount = components.filter(component => component.combinedFrom).length + 1;

  const combined: SectionComponent = {
    id: combinedId,
    name: name ?? `Combined Section ${combinedCount}`,
    type: 'custom-shape',
    geometry: {
      points: keyholeAll(rings).map(relative),
      rings: rings.map(ring => ring.map(relative)),
    },
    position: center,
    rotation: 0,
    operation: 'add',
    materialId: additive[0].materialId,
    visible: true,
    locked: false,
    combinedFrom: clone(members),
    combinedSourceFrame: { position: { ...center }, rotation: 0 },
  };

  const result: SectionComponent[] = [];
  components.forEach((component, index) => {
    if (index === firstIndex) result.push(combined);
    if (!memberIds.has(component.id)) result.push(component);
  });
  return { ok: true, components: result, combinedId, report: removal.report };
}

export interface OverlapRemovalReport {
  /** Material area removed (only the overlapping portion of the cut-outs). */
  removedArea: number;
  /** Cut-outs that did not overlap the material at all. */
  nonOverlapping: string[];
  /** Number of separate material pieces after removal. */
  pieces: number;
  /** Number of interior voids after removal. */
  voids: number;
}

function multiArea(multi: MultiPolygon): number {
  return multi.reduce((sum, polygon) => sum + polygon.reduce((s, ring, i) => {
    const area = Math.abs(signedArea(fromClipRingRaw(ring)));
    return s + (i === 0 ? area : -area);
  }, 0), 0);
}

function fromClipRingRaw(ring: Pair[]): Point[] {
  const pts = ring.map(([x, y]) => ({ x, y }));
  if (pts.length > 1 && pts[0].x === pts[pts.length - 1].x && pts[0].y === pts[pts.length - 1].y) pts.pop();
  return pts;
}

function multiToRings(multi: MultiPolygon): Point[][] {
  const rings: Point[][] = [];
  for (const polygon of multi) {
    polygon.forEach((ring, index) => {
      const pts = fromClipRing(ring);
      if (pts.length >= 3) rings.push(oriented(pts, index === 0));
    });
  }
  return rings;
}

/**
 * Remove the portions of `cutouts` that overlap `material` (boolean
 * difference). Cut-out area outside the material is ignored.
 */
function removeOverlaps(
  material: MultiPolygon,
  cutouts: SectionComponent[],
): { ok: true; rings: Point[][]; report: OverlapRemovalReport } | { ok: false; error: string } {
  const before = multiArea(material);
  let remaining = material;
  const nonOverlapping: string[] = [];
  for (const cutout of cutouts) {
    const region = componentRegion(cutout).map(toClip);
    if (region.length === 0) continue;
    let next: MultiPolygon;
    try {
      next = clip.difference(remaining, ...region);
    } catch {
      return { ok: false, error: `Removing the overlap of "${cutout.name}" failed.` };
    }
    if (Math.abs(multiArea(next) - multiArea(remaining)) <= 1e-9 * Math.max(1, before)) nonOverlapping.push(cutout.name);
    remaining = next;
  }
  if (remaining.length === 0 || multiArea(remaining) <= 1e-12 * Math.max(1, before)) {
    return { ok: false, error: 'The cut-outs remove all of the material.' };
  }
  const rings = multiToRings(remaining);
  return {
    ok: true,
    rings,
    report: {
      removedArea: before - multiArea(remaining),
      nonOverlapping,
      pieces: rings.filter(ring => signedArea(ring) > 0).length,
      voids: rings.filter(ring => signedArea(ring) < 0).length,
    },
  };
}

export type OverlapOutcome =
  | { ok: true; components: SectionComponent[]; report: OverlapRemovalReport }
  | { ok: false; error: string };

/**
 * Remove Overlapping Portion for an existing combined section: subtract every
 * associated cut-out (e.g. bolt-hole deductions kept by older versions) from
 * the boundary, keep only the remaining material and delete the cut-outs.
 * Position and rotation of the combined section are unchanged; the Uncombine
 * snapshot still holds the original parent/subtract shapes.
 */
export function removeOverlappingPortion(components: SectionComponent[], combinedId: string): OverlapOutcome {
  const combined = components.find(component => component.id === combinedId);
  if (!combined?.combinedFrom) return { ok: false, error: 'This shape is not a combined section.' };
  const cutouts = components.filter(component => component.parentId === combinedId && component.associationKind === 'combined-cutout');
  if (cutouts.length === 0) return { ok: false, error: 'This combined section has no cut-outs overlapping it.' };
  const material = componentRegion(combined).map(toClip);
  const removal = removeOverlaps(material, cutouts);
  if (!removal.ok) return removal;
  // Back to the combined section's local frame (undo rotation, then translation).
  const local = removal.rings.map(ring => ring.map(p => {
    const q = rotateAbout(p, -combined.rotation, combined.position);
    return { x: q.x - combined.position.x, y: q.y - combined.position.y };
  }));
  const updated: SectionComponent = {
    ...combined,
    // Parent-only edits intentionally diverge from the source snapshot.
    combinedSourceFrame: undefined,
    geometry: { ...combined.geometry, points: keyholeAll(local), rings: local },
  };
  const cutoutIds = new Set(cutouts.map(cutout => cutout.id));
  return {
    ok: true,
    report: removal.report,
    components: components
      .filter(component => !cutoutIds.has(component.id))
      .map(component => component.id === combinedId ? updated : component),
  };
}

/** Rebuild the visible material and source snapshot atomically from the same members. */
export function rebuildCombinedComponent(parent: SectionComponent, members: SectionComponent[]): SectionComponent {
  const result = combineComponents(members, members.map(c => c.id), parent.id, parent.name);
  if (!result.ok) throw new Error(`Cannot update combined section "${parent.name}": ${result.error}`);
  const combined = result.components.find(c => c.id === parent.id)!;
  return { ...parent, geometry: combined.geometry, position: combined.position, rotation: 0,
    combinedFrom: clone(members), combinedSourceFrame: combined.combinedSourceFrame };
}

/** Materialize the source plates in the current parent pose, including legacy files. */
export function combinedMembersInWorld(combined: SectionComponent): SectionComponent[] {
  const members = combined.combinedFrom;
  if (!members?.length) throw new Error('Combined section has no source plates.');
  let frame = combined.combinedSourceFrame;
  if (!frame) {
    // Older files stored world-space sources but no source frame. Recover their
    // original union centroid rather than treating local points as world points.
    const original = combineComponents(members, members.map(c => c.id), combined.id, combined.name);
    if (!original.ok) throw new Error(`Cannot recover combined source frame: ${original.error}`);
    frame = { position: original.components[0].position, rotation: 0 };
  }
  if (![frame.position.x, frame.position.y, frame.rotation, combined.position.x, combined.position.y, combined.rotation].every(Number.isFinite)) throw new Error('Invalid combined source frame.');
  const angle = combined.rotation - frame.rotation;
  if (!angle && combined.position.x === frame.position.x && combined.position.y === frame.position.y) return clone(members);
  return members.map(member => {
    const rotated = rotateAbout(member.position, angle, frame.position);
    const position = { x: rotated.x + combined.position.x - frame.position.x, y: rotated.y + combined.position.y - frame.position.y };
    if (angle && !member.combinedFrom && !member.geometry.boltDeductions && !member.parentId && ['rectangle', 'triangle', 'polygon', 'custom-shape'].includes(member.type)) {
      const map = (p: Point) => {
        const q = rotateAbout(p, angle, frame!.position);
        return { x: q.x + combined.position.x - frame!.position.x, y: q.y + combined.position.y - frame!.position.y };
      };
      const rings = componentRegion(member).flat().map(ring => ring.map(map));
      return { ...clone(member), type: 'custom-shape' as const, position: { x: 0, y: 0 }, rotation: 0,
        geometry: { ...clone(member.geometry), points: keyholeAll(rings), rings } };
    }
    return { ...clone(member), position, rotation: member.rotation + angle };
  });
}

/** Compare material, not keyhole bridge order or tessellation vertex ordering. */
export function sameComponentMaterial(a: SectionComponent, b: SectionComponent): boolean {
  const first = componentRegion(a).map(toClip), second = componentRegion(b).map(toClip);
  const firstRings = componentRegion(a).flat(), secondRings = componentRegion(b).flat();
  // Equal boundaries can differ by roundoff after world/local rotations. Avoid
  // asking the clipping sweep to subtract almost-coincident edges in that case.
  const covered = (source: Point[][], target: Point[][]) => source.every(ring => ring.every((p, i) => {
    const q = ring[(i + 1) % ring.length], dx = q.x - p.x, dy = q.y - p.y;
    const length = Math.hypot(dx, dy);
    if (length < 1e-10) return true;
    const intervals: [number, number][] = [];
    for (const other of target) for (let j = 0; j < other.length; j++) {
      const c = other[j], d = other[(j + 1) % other.length];
      if (Math.abs(dx * (c.y - p.y) - dy * (c.x - p.x)) > 1e-7 * length ||
        Math.abs(dx * (d.y - p.y) - dy * (d.x - p.x)) > 1e-7 * length) continue;
      const ts = [((c.x - p.x) * dx + (c.y - p.y) * dy) / (length * length),
        ((d.x - p.x) * dx + (d.y - p.y) * dy) / (length * length)].sort((x, y) => x - y);
      intervals.push([Math.max(0, ts[0]), Math.min(1, ts[1])]);
    }
    let end = 0;
    for (const [lo, hi] of intervals.sort((x, y) => x[0] - y[0])) {
      if (hi < 0 || lo > 1) continue;
      if (lo > end + 1e-7 / length) return false;
      end = Math.max(end, hi);
    }
    return end >= 1 - 1e-7 / length;
  }));
  if (first.length === second.length && firstRings.length === secondRings.length &&
    covered(firstRings, secondRings) && covered(secondRings, firstRings)) return true;
  const area = Math.max(1, multiArea(first), multiArea(second));
  return multiArea(clip.difference(first, second)) + multiArea(clip.difference(second, first)) <= area * 1e-9;
}

export type UncombineOutcome =
  | { ok: true; components: SectionComponent[]; restoredIds: string[] }
  | { ok: false; error: string };

/** Restore the current source geometry of a combined section in its parent pose. */
export function uncombineComponent(components: SectionComponent[], combinedId: string): UncombineOutcome {
  const combined = components.find(component => component.id === combinedId);
  if (!combined?.combinedFrom?.length) return { ok: false, error: 'This shape is not a combined section.' };
  let restored: SectionComponent[];
  try { restored = combinedMembersInWorld(combined); }
  catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
  const restoredIds = new Set(restored.map(component => component.id));
  const result: SectionComponent[] = [];
  for (const component of components) {
    if (component.id === combinedId) {
      result.push(...restored);
      continue;
    }
    if (component.parentId === combinedId && component.associationKind === 'combined-cutout') continue;
    if (restoredIds.has(component.id)) continue; // defensive: never duplicate ids
    result.push(component);
  }
  return { ok: true, components: result, restoredIds: restored.map(component => component.id) };
}

/** Keep cut-outs locked to their combined section's position and rotation. */
export function synchronizeCombinedCutouts(components: SectionComponent[]): SectionComponent[] {
  const parents = new Map(components.filter(component => component.combinedFrom).map(component => [component.id, component]));
  let changed = false;
  const result: SectionComponent[] = [];
  for (const component of components) {
    if (component.associationKind !== 'combined-cutout' || !component.parentId || !component.managedByParent) {
      result.push(component);
      continue;
    }
    const parent = parents.get(component.parentId);
    if (!parent) {
      changed = true; // combined section deleted → its cut-outs go with it
      continue;
    }
    const offset = component.combinedOffset ?? { x: 0, y: 0 };
    const position = rotateAbout(
      { x: parent.position.x + offset.x, y: parent.position.y + offset.y },
      parent.rotation,
      parent.position,
    );
    const rotation = (component.combinedBaseRotation ?? 0) + parent.rotation;
    const visible = parent.visible;
    if (
      Math.abs(position.x - component.position.x) > 1e-12
      || Math.abs(position.y - component.position.y) > 1e-12
      || rotation !== component.rotation
      || visible !== component.visible
    ) {
      changed = true;
      result.push({ ...component, position, rotation, visible });
    } else {
      result.push(component);
    }
  }
  return changed ? result : components;
}

/** Interior voids of a combined section in world coordinates. */
export function combinedVoids(comp: SectionComponent): Point[][] {
  const rings = componentRenderRings(comp);
  return rings ? rings.filter(ring => signedArea(ring) < 0) : [];
}

/** Number of separate material pieces of a combined section. */
export function combinedPieceCount(comp: SectionComponent): number {
  return (comp.geometry.rings ?? []).filter(ring => signedArea(ring) > 0).length || 1;
}

export type CutoutDeleteOutcome =
  | { ok: true; components: SectionComponent[] }
  | { ok: false; error: string };

/**
 * Delete one interior void of a combined section: the void is filled with
 * material, the single continuous closed boundary is rebuilt from the
 * remaining rings, and the outer boundary/other voids are left unchanged.
 * The Uncombine snapshot is not altered.
 */
export function deleteCombinedVoid(
  components: SectionComponent[],
  combinedId: string,
  voidIndex: number,
): CutoutDeleteOutcome {
  const combined = components.find(component => component.id === combinedId);
  const rings = combined?.geometry.rings;
  const voidPositions = (rings ?? []).map((ring, index) => (signedArea(ring) < 0 ? index : -1)).filter(index => index >= 0);
  if (!combined || !rings || voidPositions.length === 0) {
    return { ok: false, error: 'This combined section has no interior voids.' };
  }
  if (voidIndex < 0 || voidIndex >= voidPositions.length) {
    return { ok: false, error: `Void ${voidIndex + 1} does not exist.` };
  }
  const remaining = rings.filter((_, index) => index !== voidPositions[voidIndex]);
  const updated: SectionComponent = {
    ...combined,
    // Parent-only edits intentionally diverge from the source snapshot.
    combinedSourceFrame: undefined,
    geometry: {
      ...combined.geometry,
      points: keyholeAll(remaining),
      rings: remaining,
    },
  };
  return { ok: true, components: components.map(component => component.id === combinedId ? updated : component) };
}

/** Delete a subtractive cut-out (e.g. bolt-hole deduction) of a combined section. */
export function deleteCombinedCutout(components: SectionComponent[], cutoutId: string): CutoutDeleteOutcome {
  const cutout = components.find(component => component.id === cutoutId);
  if (!cutout || cutout.associationKind !== 'combined-cutout') {
    return { ok: false, error: 'The selected item is not a cut-out of a combined section.' };
  }
  return { ok: true, components: components.filter(component => component.id !== cutoutId) };
}

/** Index of the void containing `point` (world coordinates), or −1. */
export function voidAtPoint(comp: SectionComponent, point: Point): number {
  return combinedVoids(comp).findIndex(ring => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if ((a.y > point.y) !== (b.y > point.y)
        && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
    }
    return inside;
  });
}
