import { transformCadSelection, cadCreate } from '../src/engine/cad.ts';
import { combineComponents } from '../src/engine/combine.ts';
import { synchronizeBoltDeductions, DEFAULT_BOLT_DEDUCTIONS, deductionCenters } from '../src/engine/boltDeductions.ts';
import { computeSectionProperties } from '../src/engine/geometry.ts';
import type { SectionComponent, SectionProject, Point } from '../src/engine/types.ts';

let uid = 0;
function mkRect(
  width: number,
  height: number,
  pos: Point,
  bolt: boolean = true,
): SectionComponent {
  return {
    id: `r${++uid}`,
    name: 'plate',
    type: 'rectangle',
    geometry: bolt
      ? { width, height, boltDeductions: { ...DEFAULT_BOLT_DEDUCTIONS, diameter: 20, count: 2, spacing: 80, edgeDistance: 40 } }
      : { width, height },
    position: pos,
    rotation: 0,
    operation: 'add',
    materialId: 'm',
    visible: true,
    locked: false,
  };
}

function check(name: string, cond: boolean, detail = '') {
  if (cond) console.log(`ok   ${name}${detail ? ' — ' + detail : ''}`);
  else console.error(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
}

// Build two overlapping rectangles with bolt deductions, combine them,
// then try CAD transforms on the combined component.
const r1 = mkRect(200, 100, { x: 0, y: 0 });
const r2 = mkRect(200, 100, { x: 100, y: 0 });
const beforeCombine: SectionProject = { components: [r1, r2], drawingEntities: [], units: 'mm', name: 't' };

// Synchronize deductions first (as the store would), then combine.
const synced = synchronizeBoltDeductions(beforeCombine.components);
// Collect the deduction children too so combine sees them.
const allIds = [r1.id, r2.id, ...synced.filter(c => c.parentId).map(c => c.id)];
const combined = combineComponents(synced, allIds, 'combined-1', 'Test Combined');
check('combine succeeds', combined.ok, combined.ok ? '' : combined.error);
if (!combined.ok) { console.log('\nDone.'); process.exit(1); }

const combinedComp = combined.components.find(c => c.id === 'combined-1')!;
check('combined component exists', !!combinedComp);
check('combined is custom-shape', combinedComp.type === 'custom-shape');
check('combined has combinedFrom', !!combinedComp.combinedFrom);
check('source plates preserve bolt config',
  combinedComp.combinedFrom!.filter(m => !m.parentId).every(m => m.geometry.boltDeductions !== undefined));

// The combined area should reflect the bolt holes (subtracted during union).
const areaBefore = computeSectionProperties(combined.components).props.area;
const posBefore = combinedComp.position;
check('combined area reflects deductions', areaBefore < 40000, `area=${areaBefore}`);

const project: SectionProject = { components: combined.components, drawingEntities: [], units: 'mm', name: 't' };

// ─── MOVE ───────────────────────────────────────────────────────────────────
{
  let moved;
  try {
    moved = transformCadSelection(project, ['combined-1'], 'MOVE', [{ x: 0, y: 0 }, { x: 50, y: 30 }]);
    check('MOVE: combined transforms without block', true);
  } catch (e) {
    check('MOVE: combined transforms without block', false, (e as Error).message);
  }
  if (moved) {
    const mc = moved.components.find(c => c.id === 'combined-1')!;
    check('MOVE: combined position moved',
      Math.abs((mc.position.x - posBefore.x) - 50) < 1e-6 && Math.abs((mc.position.y - posBefore.y) - 30) < 1e-6,
      `delta=(${mc.position.x - posBefore.x},${mc.position.y - posBefore.y})`);
    const areaAfter = computeSectionProperties(moved.components).props.area;
    check('MOVE: area unchanged (holes move with polygon)', Math.abs(areaAfter - areaBefore) < 1e-3, `area=${areaAfter}`);
  }
}

// ─── COPY ──────────────────────────────────────────────────────────────────
{
  let copied;
  try {
    copied = transformCadSelection(project, ['combined-1'], 'COPY', [{ x: 0, y: 0 }, { x: 200, y: 0 }]);
    check('COPY: combined transforms without block', true);
  } catch (e) {
    check('COPY: combined transforms without block', false, (e as Error).message);
  }
  if (copied) {
    const parents = copied.components.filter(c => !c.parentId);
    check('COPY: two combined components', parents.length === 2, `${parents.length} parents`);
  }
}

// ─── ROTATE ────────────────────────────────────────────────────────────────
{
  let rotated;
  try {
    rotated = transformCadSelection(project, ['combined-1'], 'ROTATE', [{ x: 0, y: 0 }, 90]);
    check('ROTATE: combined transforms without block', true);
  } catch (e) {
    check('ROTATE: combined transforms without block', false, (e as Error).message);
  }
}

// ─── SCALE ─────────────────────────────────────────────────────────────────
{
  let scaled;
  try {
    scaled = transformCadSelection(project, ['combined-1'], 'SCALE', [{ x: 0, y: 0 }, 2]);
    check('SCALE: combined transforms without block', true);
  } catch (e) {
    check('SCALE: combined transforms without block', false, (e as Error).message);
  }
  if (scaled) {
    const areaAfter = computeSectionProperties(scaled.components).props.area;
    check('SCALE: area scales by 4', Math.abs(areaAfter - areaBefore * 4) < areaBefore * 0.01, `area=${areaAfter}`);
  }
}

// ─── MIRROR ────────────────────────────────────────────────────────────────
{
  let mirrored;
  try {
    mirrored = transformCadSelection(project, ['combined-1'], 'MIRROR', [{ x: 0, y: 0 }, { x: 0, y: 1 }]);
    check('MIRROR: combined transforms without block', true);
  } catch (e) {
    check('MIRROR: combined transforms without block', false, (e as Error).message);
  }
}

console.log('\nDone.');
