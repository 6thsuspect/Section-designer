import assert from 'node:assert/strict';
import { transformCadSelection, cadCreate, stretchCad } from '../src/engine/cad.ts';
import { executeCadExtended, isExtendedCadCommand } from '../src/engine/cadExtended.ts';
import { synchronizeBoltDeductions, deductionCenters, DEFAULT_BOLT_DEDUCTIONS } from '../src/engine/boltDeductions.ts';
import { computeSectionProperties } from '../src/engine/geometry.ts';
import type { SectionComponent, SectionProject, Point } from '../src/engine/types.ts';

let uid = 0;
function mkRect(
  width: number,
  height: number,
  pos: Point = { x: 0, y: 0 },
  bolt: boolean = true,
  rotation = 0,
): SectionComponent {
  return {
    id: `r${++uid}`,
    name: 'plate',
    type: 'rectangle',
    geometry: bolt
      ? { width, height, boltDeductions: { ...DEFAULT_BOLT_DEDUCTIONS, diameter: 20, count: 3, spacing: 80, edgeDistance: 40 } }
      : { width, height },
    position: pos,
    rotation,
    operation: 'add',
    materialId: 'm',
    visible: true,
    locked: false,
  };
}

function childrenOf(project: SectionProject, parentId: string): SectionComponent[] {
  return project.components.filter((c) => c.parentId === parentId);
}

function check(name: string, cond: boolean, detail = '') {
  if (cond) console.log(`ok   ${name}${detail ? ' — ' + detail : ''}`);
  else console.error(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
}

// ─── MOVE ───────────────────────────────────────────────────────────────────
{
  const plate = mkRect(300, 100, { x: 0, y: 0 });
  const project: SectionProject = { components: [plate], drawingEntities: [], units: 'mm', name: 't' };
  const moved = transformCadSelection(project, [plate.id], 'MOVE', [
    { x: 0, y: 0 },
    { x: 100, y: 50 },
  ]);
  const synced = synchronizeBoltDeductions(moved.components);
  check('MOVE: parent moved', synced[0].position.x === 100 && synced[0].position.y === 50);
  const kids = childrenOf({ components: synced }, synced[0].id);
  check('MOVE: deduction children regenerated', kids.length === 3, `${kids.length} children`);
  // children should be at plate position + rotated offsets
  const centers = deductionCenters(synced[0]);
  check('MOVE: children follow parent', kids.every((k, i) =>
    Math.abs(k.position.x - centers[i].x) < 1e-6 && Math.abs(k.position.y - centers[i].y) < 1e-6));
  // area should reflect holes subtracted
  const area = computeSectionProperties(synced).props.area;
  check('MOVE: area reflects deductions', area < 300 * 100, `area=${area}`);
}

// ─── COPY ──────────────────────────────────────────────────────────────────
{
  const plate = mkRect(300, 100, { x: 0, y: 0 });
  const project: SectionProject = { components: [plate], drawingEntities: [], units: 'mm', name: 't' };
  const copied = transformCadSelection(project, [plate.id], 'COPY', [
    { x: 0, y: 0 },
    { x: 200, y: 0 },
  ]);
  const synced = synchronizeBoltDeductions(copied.components);
  check('COPY: two parents', synced.filter((c) => !c.parentId).length === 2);
  // original at 0, copy at 200
  const parents = synced.filter((c) => !c.parentId);
  const originalKids = childrenOf({ components: synced }, parents[0].id);
  const copyKids = childrenOf({ components: synced }, parents[1].id);
  check('COPY: original has children', originalKids.length === 3);
  check('COPY: copy has children', copyKids.length === 3);
  check('COPY: copy children offset by 200', copyKids.every((k, i) =>
    Math.abs(k.position.x - (originalKids[i].position.x + 200)) < 1e-6));
}

// ─── ROTATE ────────────────────────────────────────────────────────────────
{
  const plate = mkRect(300, 100, { x: 0, y: 0 });
  const project: SectionProject = { components: [plate], drawingEntities: [], units: 'mm', name: 't' };
  const rotated = transformCadSelection(project, [plate.id], 'ROTATE', [
    { x: 0, y: 0 },
    90,
  ]);
  const synced = synchronizeBoltDeductions(rotated.components);
  check('ROTATE: parent rotated 90°', Math.abs(synced[0].rotation - 90) < 1e-6);
  const kids = childrenOf({ components: synced }, synced[0].id);
  check('ROTATE: children regenerated', kids.length === 3);
  const centers = deductionCenters(synced[0]);
  check('ROTATE: children follow rotation', kids.every((k, i) =>
    Math.abs(k.position.x - centers[i].x) < 1e-6 && Math.abs(k.position.y - centers[i].y) < 1e-6));
}

// ─── SCALE ─────────────────────────────────────────────────────────────────
{
  const plate = mkRect(300, 100, { x: 0, y: 0 });
  const project: SectionProject = { components: [plate], drawingEntities: [], units: 'mm', name: 't' };
  const scaled = transformCadSelection(project, [plate.id], 'SCALE', [
    { x: 0, y: 0 },
    2,
  ]);
  const synced = synchronizeBoltDeductions(scaled.components);
  check('SCALE: width doubled', Math.abs(synced[0].geometry.width! - 600) < 1e-6);
  check('SCALE: bolt diameter doubled', Math.abs(synced[0].geometry.boltDeductions!.diameter - 40) < 1e-6);
  check('SCALE: edgeDistance doubled', Math.abs(synced[0].geometry.boltDeductions!.edgeDistance! - 80) < 1e-6);
  const kids = childrenOf({ components: synced }, synced[0].id);
  check('SCALE: children regenerated', kids.length === 3);
  const centers = deductionCenters(synced[0]);
  check('SCALE: children follow scaled plate', kids.every((k, i) =>
    Math.abs(k.position.x - centers[i].x) < 1e-6 && Math.abs(k.position.y - centers[i].y) < 1e-6));
}

// ─── MIRROR ────────────────────────────────────────────────────────────────
{
  const plate = mkRect(300, 100, { x: 100, y: 0 });
  const project: SectionProject = { components: [plate], drawingEntities: [], units: 'mm', name: 't' };
  const mirrored = transformCadSelection(project, [plate.id], 'MIRROR', [
    { x: 0, y: 0 },
    { x: 0, y: 1 },
  ]);
  const synced = synchronizeBoltDeductions(mirrored.components);
  // MIRROR is a copy: original stays, mirrored copy is appended.
  const mirroredParent = synced.find((c) => !c.parentId && c.id !== plate.id)!;
  check('MIRROR: parent stays rectangle', mirroredParent.type === 'rectangle');
  check('MIRROR: bolt config preserved', mirroredParent.geometry.boltDeductions !== undefined);
  check('MIRROR: parent mirrored (x→−x about origin)', Math.abs(mirroredParent.position.x - (-100)) < 1e-6);
  const kids = childrenOf({ components: synced }, mirroredParent.id);
  check('MIRROR: children regenerated', kids.length === 3);
  const centers = deductionCenters(mirroredParent);
  check('MIRROR: children follow mirrored plate', kids.every((k, i) =>
    Math.abs(k.position.x - centers[i].x) < 1e-6 && Math.abs(k.position.y - centers[i].y) < 1e-6));
}

// ─── STRETCH (full move) ───────────────────────────────────────────────────
{
  const plate = mkRect(300, 100, { x: 0, y: 0 });
  const project: SectionProject = { components: [plate], drawingEntities: [], units: 'mm', name: 't' };
  // Full-plate stretch: a window enclosing the whole plate moves it.
  const stretched = stretchCad(project, [
    { x: -200, y: -100 },
    { x: 200, y: 100 },
  ], { kind: 'window', a: { x: -200, y: -100 }, b: { x: 200, y: 100 } });
  const synced = synchronizeBoltDeductions(stretched.components);
  check('STRETCH: parent moved', synced[0].position.x !== 0 || synced[0].position.y !== 0);
  const kids = childrenOf({ components: synced }, synced[0].id);
  check('STRETCH: children regenerated', kids.length === 3);
}

// ─── OFFSET ─────────────────────────────────────────────────────────────────
{
  const plate = mkRect(300, 100, { x: 0, y: 0 });
  const project: SectionProject = { components: [plate], drawingEntities: [], units: 'mm', name: 't' };
  const offset = executeCadExtended(project, [plate.id], 'OFFSET', [
    20,
    { x: 200, y: 0 },
  ]);
  const synced = synchronizeBoltDeductions(offset.components);
  const parents = synced.filter((c) => !c.parentId);
  check('OFFSET: new offset parent created', parents.length === 2);
  const offsetParent = parents.find((p) => p.id !== plate.id)!;
  check('OFFSET: offset parent has bolt config', offsetParent.geometry.boltDeductions !== undefined);
  check('OFFSET: offset parent wider', offsetParent.geometry.width! > 300);
}

// ─── Deduction children still blocked from direct transform ─────────────────
{
  const plate = mkRect(300, 100, { x: 0, y: 0 });
  const project: SectionProject = { components: [plate], drawingEntities: [], units: 'mm', name: 't' };
  const synced = synchronizeBoltDeductions(project.components);
  const kid = synced.find((c) => c.parentId === plate.id)!;
  assert.ok(kid, 'deduction child should exist');
  assert.throws(
    () => transformCadSelection({ ...project, components: synced }, [kid.id], 'MOVE', [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
    ]),
    /Select unlocked objects first|Associated bolt deductions/,
    'deduction child should be blocked from direct MOVE (locked)',
  );
  check('Direct transform of deduction child still blocked', true);
}

console.log('\nDone.');
