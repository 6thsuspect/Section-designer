import { computeSectionProperties } from '../src/engine/geometry.ts';
import type { SectionComponent, Point } from '../src/engine/types.ts';

let uid = 0;
function mkComp(geometry: SectionComponent['geometry'], type: SectionComponent['type'] = 'rectangle', operation: SectionComponent['operation'] = 'add', position: Point = { x: 0, y: 0 }): SectionComponent {
  return {
    id: `t${++uid}`, name: 'test', type, geometry, position,
    rotation: 0, operation, materialId: 'm', visible: true, locked: false,
  };
}
function check(name: string, actual: number, expected: number, relTol = 1e-6, absTol = 1e-9) {
  const diff = Math.abs(actual - expected);
  const tol = Math.max(absTol, Math.abs(expected) * relTol);
  if (!(diff <= tol)) console.error(`FAIL ${name}: actual=${actual} expected=${expected} (diff=${diff})`);
  else console.log(`ok   ${name}: actual=${actual.toPrecision(8)} expected=${expected.toPrecision(8)}`);
}

// ─── Voided section: the equal-area (plastic) axis is non-unique across a ──
// full-height void (area-left stays exactly A/2 there). The axis must be placed
// at the centroid (s=0) clamped to the void band — NOT at an arbitrary void
// edge (the old bisection bug). The plastic modulus is constant across a void,
// so it must not change.

// Case 1: symmetric two-plate section. Left x[-350,-100], right x[100,350];
// void x[-100,100]. A_left = A_right = 250000 = half → flat region.
// Centroid x=0 lies inside the void → axis at centroid (yP=0).
{
  const left = mkComp({ width: 250, height: 1000 }, 'rectangle', 'add', { x: -225, y: 0 });
  const right = mkComp({ width: 250, height: 1000 }, 'rectangle', 'add', { x: 225, y: 0 });
  const r = computeSectionProperties([left, right]).props;
  check('void-sym centroidX', r.centroidX, 0, 1e-9, 1e-9);
  check('void-sym yP (centroid in void)', r.yP, 0, 1e-9, 1e-9);
  check('void-sym zP (symmetric about y)', r.zP, 0, 1e-9, 1e-9);
  console.log(`     void-sym: area=${r.area} (expect 500000) yP=${r.yP} zP=${r.zP}`);
}

// Case 2: equal-area plates but centroid OUTSIDE the void (to the left).
// Left x[-1000,-100] (w900,h1000, A=900000, cx=-550); right x[100,200] (w100,h9000, A=900000, cx=150).
// Void x[-100,100]. A_left = A_right = 900000 = half → flat region.
// Centroid x = (-550+150)/2 = -200 (left of void). Void in s=[100,300]; clamp(0,100,300)=100.
// → yP = 100, abs x = -200 + 100 = -100 (void left edge).
{
  const left = mkComp({ width: 900, height: 1000 }, 'rectangle', 'add', { x: -550, y: 0 });
  const right = mkComp({ width: 100, height: 9000 }, 'rectangle', 'add', { x: 150, y: 0 });
  const r = computeSectionProperties([left, right]).props;
  check('void-edge centroidX', r.centroidX, -200, 1e-9);
  check('void-edge yP (clamps to void edge)', r.yP, 100, 1e-6);
  check('void-edge abs x (void left edge)', r.centroidX + r.yP, -100, 1e-6);
  console.log(`     void-edge: centroidX=${r.centroidX.toFixed(4)} yP=${r.yP.toFixed(4)} (abs x=${(r.centroidX + r.yP).toFixed(4)})`);
}

// Case 3: horizontal void (material on top and bottom). Symmetric → zP=0.
// Top y[100,350], bottom y[-350,-100]; void y[-100,100]. A_top=A_bot=250000=half.
{
  const top = mkComp({ width: 1000, height: 250 }, 'rectangle', 'add', { x: 0, y: 225 });
  const bot = mkComp({ width: 1000, height: 250 }, 'rectangle', 'add', { x: 0, y: -225 });
  const r = computeSectionProperties([top, bot]).props;
  check('void-hz centroidY', r.centroidY, 0, 1e-9, 1e-9);
  check('void-hz zP (centroid in void)', r.zP, 0, 1e-9, 1e-9);
  check('void-hz yP (symmetric about x)', r.yP, 0, 1e-9, 1e-9);
  console.log(`     void-hz: area=${r.area} (expect 500000) zP=${r.zP} yP=${r.yP}`);
}

// Case 4: the bc1-style case — verify the plastic modulus is unchanged by the
// axis repositioning (modulus is constant across a void). Symmetric two-plate:
// Wpl,u = ∫|y - yP| dA. With plates spanning y[-500,500] and yP=0:
// Wpl,u = 2 * ∫_{-500}^{0} (0 - y) dA_per_plate... compute directly:
// For each plate (250 wide), ∫_{-500}^{500} |y| * 250 dy = 250 * 2 * ∫_0^500 y dy = 250 * 500^2 = 62,500,000.
// Two plates → 125,000,000.
{
  const left = mkComp({ width: 250, height: 1000 }, 'rectangle', 'add', { x: -225, y: 0 });
  const right = mkComp({ width: 250, height: 1000 }, 'rectangle', 'add', { x: 225, y: 0 });
  const r = computeSectionProperties([left, right]).props;
  check('void-sym Wplu (modulus constant in void)', r.Wplu, 125_000_000, 1e-3);
  console.log(`     void-sym Wplu=${r.Wplu} (expect 125000000)`);
}

console.log('\nDone.');
