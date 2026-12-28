import { computeSectionProperties } from '../src/engine/geometry.ts';
import { combineComponents } from '../src/engine/combine.ts';
import type { SectionComponent, Point } from '../src/engine/types.ts';

let uid = 0;
function mkComp(geometry: SectionComponent['geometry'], type: SectionComponent['type'] = 'rectangle', operation: SectionComponent['operation'] = 'add', position: Point = { x: 0, y: 0 }): SectionComponent {
  return {
    id: `t${++uid}`, name: 'test', type, geometry, position,
    rotation: 0, operation, materialId: 'm', visible: true, locked: false,
  };
}
function polyArea(pts: Point[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    a += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return a / 2;
}
function ringYRangeAt(pts: Point[], xc: number): [number, number] | null {
  const crosses: number[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if ((a.x - xc) * (b.x - xc) <= 0 && a.x !== b.x) {
      const t = (xc - a.x) / (b.x - a.x);
      crosses.push(a.y + t * (b.y - a.y));
    }
  }
  if (crosses.length < 2) return null;
  crosses.sort((p, q) => p - q);
  return [crosses[0], crosses[crosses.length - 1]];
}
function numericVerticalAxis(rings: { pts: Point[]; sign: number }[]): number {
  const allX: number[] = [];
  for (const r of rings) for (const p of r.pts) allX.push(p.x);
  const xMin = Math.min(...allX), xMax = Math.max(...allX);
  const A = rings.reduce((s, r) => s + r.sign * Math.abs(polyArea(r.pts)), 0);
  const half = A / 2;
  function areaLeft(x: number): number {
    const steps = 12000;
    const dx = (x - xMin) / steps;
    let s = 0;
    for (let i = 0; i < steps; i++) {
      const xc = xMin + (i + 0.5) * dx;
      if (xc >= x) break;
      let net = 0;
      for (const r of rings) {
        const ys = ringYRangeAt(r.pts, xc);
        if (ys) net += r.sign * (ys[1] - ys[0]);
      }
      if (net > 0) s += net * dx;
    }
    return s;
  }
  let lo = xMin, hi = xMax;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (areaLeft(mid) < half) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
function check(name: string, actual: number, expected: number, relTol = 1e-6, absTol = 1e-9) {
  const diff = Math.abs(actual - expected);
  const tol = Math.max(absTol, Math.abs(expected) * relTol);
  if (!(diff <= tol)) console.error(`FAIL ${name}: actual=${actual} expected=${expected} (diff=${diff})`);
  else console.log(`ok   ${name}: actual=${actual.toPrecision(8)} expected=${expected.toPrecision(8)}`);
}

// Combine: rectangle 300×200 (add) + circle r=40 at (80,0) (subtract)
{
  const rect = mkComp({ width: 300, height: 200 }, 'rectangle', 'add', { x: 0, y: 0 });
  const hole = mkComp({ radius: 40 }, 'circle', 'subtract', { x: 80, y: 0 });
  const outcome = combineComponents([rect, hole], [rect.id, hole.id], 'combined1', 'Test Combined');
  if (!outcome.ok) { console.error('combine failed:', outcome.error); process.exit(1); }
  const r = computeSectionProperties(outcome.components).props;

  // Build world-frame rings from the combined component's local rings + position.
  const combined = outcome.components.find(c => c.id === 'combined1')!;
  const pos = combined.position;
  const rings = (combined.geometry.rings ?? []).map(ring => ring.map(p => ({ x: p.x + pos.x, y: p.y + pos.y })));
  // Determine signs: outer CCW (+1), holes CW (-1)
  const signedRings = rings.map(ring => ({ pts: ring, sign: polyArea(ring) > 0 ? 1 : -1 }));
  const expected = numericVerticalAxis(signedRings);
  check('combined rect+hole yP (abs)', r.centroidX + r.yP, expected, 1e-3);
  check('combined area', r.area, 300 * 200 - Math.PI * 40 * 40, 1e-3);
  console.log(`     combined: centroid=(${r.centroidX.toFixed(4)}, ${r.centroidY.toFixed(4)}) yP=${r.yP.toFixed(4)} area=${r.area}  numeric=${expected.toFixed(4)}`);
}

// Combine two rectangles forming an L (asymmetric, no holes)
{
  const r1 = mkComp({ width: 100, height: 200 }, 'rectangle', 'add', { x: -50, y: 0 });     // left tall
  const r2 = mkComp({ width: 200, height: 100 }, 'rectangle', 'add', { x: 50, y: -50 });    // right wide bottom
  const outcome = combineComponents([r1, r2], [r1.id, r2.id], 'combinedL', 'L Combined');
  if (!outcome.ok) { console.error('combine failed:', outcome.error); process.exit(1); }
  const r = computeSectionProperties(outcome.components).props;
  const combined = outcome.components.find(c => c.id === 'combinedL')!;
  const pos = combined.position;
  const rings = (combined.geometry.rings ?? []).map(ring => ring.map(p => ({ x: p.x + pos.x, y: p.y + pos.y })));
  const signedRings = rings.map(ring => ({ pts: ring, sign: polyArea(ring) > 0 ? 1 : -1 }));
  const expected = numericVerticalAxis(signedRings);
  check('combined L yP (abs)', r.centroidX + r.yP, expected, 1e-3);
  console.log(`     combined L: centroid=(${r.centroidX.toFixed(4)}, ${r.centroidY.toFixed(4)}) yP=${r.yP.toFixed(4)} area=${r.area}  numeric=${expected.toFixed(4)}`);
}

console.log('\nDone.');
