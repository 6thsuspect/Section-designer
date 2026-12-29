import { combineComponents } from '../src/engine/combine.ts';
import { computeSectionProperties } from '../src/engine/geometry.ts';
import type { SectionComponent, Point } from '../src/engine/types.ts';

function check(name: string, cond: boolean, detail = '') {
  if (cond) console.log(`ok   ${name}${detail ? ' — ' + detail : ''}`);
  else console.error(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
}

let uid = 0;
function mkComp(geometry: SectionComponent['geometry'], id: string, pos: Point = { x: 0, y: 0 }): SectionComponent {
  return {
    id, name: 'test', type: 'rectangle', geometry, position: pos,
    rotation: 0, operation: 'add', materialId: 'm', visible: true, locked: false,
  };
}

// ─── Two disconnected rectangles ───────────────────────────────────────────
{
  // r1: 100×100 at (0,0) → centroid (0,0), area 10000
  // r2: 50×200 at (500,0) → centroid (500,0), area 10000
  const r1 = mkComp({ width: 100, height: 100 }, 'r1', { x: 0, y: 0 });
  const r2 = mkComp({ width: 50, height: 200 }, 'r2', { x: 500, y: 0 });
  const out = combineComponents([r1, r2], ['r1', 'r2'], 'comb');
  check('disconnected combine succeeds', out.ok, out.ok ? '' : out.error);
  if (!out.ok) { console.log('\nDone.'); process.exit(1); }

  const combined = out.components.find(c => c.id === 'comb')!;
  check('combined is custom-shape', combined.type === 'custom-shape');
  check('combined has combinedFrom', !!combined.combinedFrom);
  check('combined stores both sources', combined.combinedFrom!.length === 2);

  const props = computeSectionProperties(out.components).props;
  // Area should be sum of both rectangles.
  check('disconnected area = sum', Math.abs(props.area - (100 * 100 + 50 * 200)) < 1e-9, `area=${props.area}`);

  // Centroid = area-weighted average: (0×10000 + 500×10000) / 20000 = 250
  const expectedCx = (0 * 100 * 100 + 500 * 50 * 200) / (100 * 100 + 50 * 200);
  check('disconnected centroid X', Math.abs(props.centroidX - expectedCx) < 1e-6, `cx=${props.centroidX} expected=${expectedCx}`);

  // Ix about centroid: each piece contributes Ix_own + A·dy²
  // r1: Ix = 100·100³/12 = 8333333.33, dy = 0-0 = 0 → 8333333.33
  // r2: Ix = 50·200³/12 = 33333333.33, dy = 0-0 = 0 → 33333333.33
  const Ix1 = 100 * 100 ** 3 / 12;
  const Ix2 = 50 * 200 ** 3 / 12;
  const expectedIx = Ix1 + Ix2;  // both centroids at y=0
  check('disconnected Ix', Math.abs(props.Ix - expectedIx) < 1e-6, `Ix=${props.Ix} expected=${expectedIx}`);

  // Iy about centroid
  const Iy1 = 100 * 100 ** 3 / 12;  // width·height³/12
  const Iy2 = 200 * 50 ** 3 / 12;   // height·width³/12
  const dx1 = 0 - expectedCx;
  const dx2 = 500 - expectedCx;
  const expectedIy = Iy1 + 100 * 100 * dx1 * dx1 + Iy2 + 50 * 200 * dx2 * dx2;
  check('disconnected Iy', Math.abs(props.Iy - expectedIy) < 1e-6, `Iy=${props.Iy} expected=${expectedIy}`);
}

// ─── Three separated plates (stiffener assembly) ──────────────────────────
{
  const plates = [
    mkComp({ width: 200, height: 20 }, 'top', { x: 0, y: 500 }),
    mkComp({ width: 20, height: 160 }, 'web', { x: -90, y: 0 }),
    mkComp({ width: 20, height: 160 }, 'web2', { x: 90, y: 0 }),
  ];
  const out = combineComponents(plates, plates.map(p => p.id), 'assembly');
  check('three disconnected plates combine', out.ok, out.ok ? '' : out.error);
  if (!out.ok) { console.log('\nDone.'); process.exit(1); }

  const props = computeSectionProperties(out.components).props;
  const expectedArea = 200 * 20 + 20 * 160 + 20 * 160;
  check('three-plate area', Math.abs(props.area - expectedArea) < 1e-9, `area=${props.area}`);
  check('three-plate positive area', props.area > 0);
}

// ─── Disconnected with subtractive cut-out ────────────────────────────────
{
  // plate: 100×100 at (0,0), far: 80×80 at (600,0), cutout: 30×30 at (0,0) (inside plate)
  const plate = mkComp({ width: 100, height: 100 }, 'plate', { x: 0, y: 0 });
  const farPlate = mkComp({ width: 80, height: 80 }, 'far', { x: 600, y: 0 });
  const cutout = { ...mkComp({ width: 30, height: 30 }, 'cut'), operation: 'subtract' as const, position: { x: 0, y: 0 } };

  const out = combineComponents([plate, farPlate, cutout], ['plate', 'far', 'cut'], 'comb2');
  check('disconnected with cutout combines', out.ok, out.ok ? '' : out.error);
  if (!out.ok) { console.log('\nDone.'); process.exit(1); }

  const props = computeSectionProperties(out.components).props;
  const expectedArea = 100 * 100 - 30 * 30 + 80 * 80;
  check('disconnected+cutout area', Math.abs(props.area - expectedArea) < 1e-9, `area=${props.area} expected=${expectedArea}`);
}

// ─── Properties invariant under rigid transform ──────────────────────────
{
  const r1 = mkComp({ width: 100, height: 100 }, 'r1', { x: 0, y: 0 });
  const r2 = mkComp({ width: 50, height: 200 }, 'r2', { x: 500, y: 0 });
  const out = combineComponents([r1, r2], ['r1', 'r2'], 'comb3');
  if (!out.ok) { console.log('\nDone.'); process.exit(1); }
  const props1 = computeSectionProperties(out.components).props;

  const posed = out.components.map(c => ({
    ...c,
    position: { x: c.position.x + 1000, y: c.position.y - 500 },
    rotation: 30,
  }));
  const props2 = computeSectionProperties(posed).props;

  check('area invariant under transform', Math.abs(props1.area - props2.area) < 1e-9);
  // Polar moment Ix+Iy is invariant under rotation.
  check('polar moment invariant under transform', Math.abs((props1.Ix + props1.Iy) - (props2.Ix + props2.Iy)) < 1e-3, `${props1.Ix + props1.Iy} vs ${props2.Ix + props2.Iy}`);
}

console.log('\nDone.');
