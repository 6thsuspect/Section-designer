import { transformCadSelection, cadCreate } from '../src/engine/cad.ts';
import { computeSectionProperties } from '../src/engine/geometry.ts';
import type { SectionProject, Point } from '../src/engine/types.ts';

function check(name: string, cond: boolean, detail = '') {
  if (cond) console.log(`ok   ${name}${detail ? ' — ' + detail : ''}`);
  else console.error(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
}

// Build a project with a single rectangle.
const p: SectionProject = { components: [], drawingEntities: [], units: 'mm', name: 't', materials: [], loads: { P: 0, Mx: 0, My: 0 } };
let project = cadCreate(p, 'RECTANGLE', [{ x: 200, y: 100 }, { x: 0, y: 0 }]);
const rect = project.components[0];
check('initial rectangle type', rect.type === 'rectangle');
check('initial rectangle width', rect.geometry.width === 200);
check('initial rectangle height', rect.geometry.height === 100);
const originalArea = computeSectionProperties(project.components).props.area;

// ─── MOVE ─────────────────────────────────────────────────────────────────
{
  const moved = transformCadSelection(project, [rect.id], 'MOVE', [{ x: 0, y: 0 }, { x: 50, y: 30 }]);
  const m = moved.components[0];
  check('MOVE preserves rectangle type', m.type === 'rectangle');
  check('MOVE preserves width', m.geometry.width === 200);
  check('MOVE preserves height', m.geometry.height === 100);
  check('MOVE preserves area', Math.abs(computeSectionProperties(moved.components).props.area - originalArea) < 1e-9);
}

// ─── COPY ─────────────────────────────────────────────────────────────────
{
  const copied = transformCadSelection(project, [rect.id], 'COPY', [{ x: 0, y: 0 }, { x: 100, y: 0 }]);
  const copies = copied.components.filter(c => c.id !== rect.id);
  check('COPY produces one copy', copies.length === 1);
  if (copies.length === 1) {
    check('COPY preserves rectangle type', copies[0].type === 'rectangle');
    check('COPY preserves width', copies[0].geometry.width === 200);
    check('COPY preserves height', copies[0].geometry.height === 100);
  }
}

// ─── ROTATE ───────────────────────────────────────────────────────────────
{
  const rotated = transformCadSelection(project, [rect.id], 'ROTATE', [{ x: 0, y: 0 }, 90]);
  const r = rotated.components[0];
  check('ROTATE preserves rectangle type', r.type === 'rectangle');
  check('ROTATE preserves width', r.geometry.width === 200);
  check('ROTATE preserves height', r.geometry.height === 100);
  check('ROTATE preserves area', Math.abs(computeSectionProperties(rotated.components).props.area - originalArea) < 1e-9);
}

// ─── SCALE ─────────────────────────────────────────────────────────────────
{
  const scaled = transformCadSelection(project, [rect.id], 'SCALE', [{ x: 0, y: 0 }, 2]);
  const s = scaled.components[0];
  check('SCALE preserves rectangle type', s.type === 'rectangle');
  check('SCALE doubles width', s.geometry.width === 400);
  check('SCALE doubles height', s.geometry.height === 200);
  check('SCALE scales area by 4', Math.abs(computeSectionProperties(scaled.components).props.area - originalArea * 4) < 1e-9);
}

// ─── MIRROR ───────────────────────────────────────────────────────────────
{
  const mirrored = transformCadSelection(project, [rect.id], 'MIRROR', [{ x: 0, y: 0 }, { x: 0, y: 1 }]);
  const m = mirrored.components.find(c => c.id !== rect.id)!;
  check('MIRROR creates a copy', !!m);
  if (m) {
    check('MIRROR preserves rectangle type', m.type === 'rectangle');
    check('MIRROR preserves width', m.geometry.width === 200);
    check('MIRROR preserves height', m.geometry.height === 100);
    check('MIRROR preserves area', Math.abs(computeSectionProperties(mirrored.components).props.area - originalArea * 2) < 1e-9);
  }
}

// ─── MIRROR with bolt deductions ────────────────────────────────────────────
{
  const boltProject = cadCreate(p, 'RECTANGLE', [{ x: 200, y: 100 }, { x: 0, y: 0 }]);
  boltProject.components[0].geometry.boltDeductions = {
    diameter: 20, count: 2, spacing: 80, edgeDistance: 40, edge2Distance: 40,
  };
  const boltRect = boltProject.components[0];
  const mirrored = transformCadSelection(boltProject, [boltRect.id], 'MIRROR', [{ x: 0, y: 0 }, { x: 0, y: 1 }]);
  const m = mirrored.components.find(c => c.id !== boltRect.id)!;
  check('MIRROR with bolt deductions creates a copy', !!m);
  if (m) {
    check('MIRROR with bolt deductions preserves rectangle type', m.type === 'rectangle');
    check('MIRROR with bolt deductions preserves bolt config', m.geometry.boltDeductions !== undefined);
    check('MIRROR with bolt deductions preserves width', m.geometry.width === 200);
    check('MIRROR with bolt deductions preserves height', m.geometry.height === 100);
  }
}

// ─── MIRROR with rotation ──────────────────────────────────────────────────
{
  const rotProject = cadCreate(p, 'RECTANGLE', [{ x: 200, y: 100 }, { x: 0, y: 0 }]);
  rotProject.components[0].rotation = 45;
  const rotRect = rotProject.components[0];
  const mirrored = transformCadSelection(rotProject, [rotRect.id], 'MIRROR', [{ x: 0, y: 0 }, { x: 0, y: 1 }]);
  const m = mirrored.components.find(c => c.id !== rotRect.id)!;
  check('MIRROR rotated rectangle creates a copy', !!m);
  if (m) {
    check('MIRROR rotated rectangle preserves rectangle type', m.type === 'rectangle');
    check('MIRROR rotated rectangle preserves width', m.geometry.width === 200);
    check('MIRROR rotated rectangle preserves height', m.geometry.height === 100);
    check('MIRROR rotated rectangle computes rotation', Math.abs(m.rotation - 135) < 1e-9, `rotation=${m.rotation}`);
  }
}

// ─── OFFSET preserves rectangle type ───────────────────────────────────────
{
  const { executeCadExtended } = await import('../src/engine/cadExtended.ts');
  const offset = executeCadExtended(project, [rect.id], 'OFFSET', [10, { x: 300, y: 150 }]);
  const off = offset.components.find(c => c.id !== rect.id)!;
  check('OFFSET produces a new component', !!off);
  if (off) {
    check('OFFSET preserves rectangle type', off.type === 'rectangle');
    check('OFFSET increases width', off.geometry.width === 220);
    check('OFFSET increases height', off.geometry.height === 120);
  }
}

console.log('\nDone.');
