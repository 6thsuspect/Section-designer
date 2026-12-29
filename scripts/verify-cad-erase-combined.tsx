import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import type { StoreState } from '../src/store/useStore';
import type { SectionProject, SectionComponent, Point } from '../src/engine/types';
import type { CadApi } from '../src/components/CadCommands';

async function main() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost',
  });
  dom.window.HTMLElement.prototype.scrollTo = () => {};
  Object.defineProperties(globalThis, {
    window: { value: dom.window, configurable: true },
    document: { value: dom.window.document, configurable: true },
    navigator: { value: dom.window.navigator, configurable: true },
    HTMLElement: { value: dom.window.HTMLElement },
    Element: { value: dom.window.Element },
    SVGElement: { value: dom.window.SVGElement },
    localStorage: { value: dom.window.localStorage },
    IS_REACT_ACT_ENVIRONMENT: { value: true, writable: true },
    ResizeObserver: {
      value: class { observe() {} disconnect() {} },
    },
    requestAnimationFrame: { value: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) },
    cancelAnimationFrame: { value: (id: number) => clearTimeout(id) },
  });

  const { createRoot } = await import('react-dom/client');
  const { useStore } = await import('../src/store/useStore');
  const { useCad } = await import('../src/components/CadCommands');
  const { combineComponents } = await import('../src/engine/combine');

  let latest: { store: StoreState; cad: CadApi } | null = null;
  function Harness() {
    const store = useStore();
    const [view, setView] = React.useState({ x: -400, y: -400, w: 800, h: 800 });
    const [grid, setGrid] = React.useState(false);
    const [osnap, setOsnap] = React.useState(false);
    const cad = useCad({
      enabled: true,
      store,
      view,
      setView,
      grid,
      setGrid,
      osnap,
      setOsnap,
      save: () => {},
      open: () => {},
    });
    latest = { store, cad };
    return null;
  }
  const root = createRoot(document.getElementById('root')!);
  await act(async () => root.render(<Harness />));
  await act(async () => new Promise(resolve => setTimeout(resolve, 30)));

  const wait = (ms = 20) => act(async () => new Promise(resolve => setTimeout(resolve, ms)));

  const check = (name: string, cond: boolean, detail = '') => {
    if (cond) console.log(`ok   ${name}${detail ? ' — ' + detail : ''}`);
    else console.error(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
  };

  function mkRect(width: number, height: number, pos: Point, id: string): SectionComponent {
    return {
      id, name: `Rect ${id}`, type: 'rectangle',
      geometry: { width, height }, position: pos,
      rotation: 0, operation: 'add', materialId: 'steel-default',
      visible: true, locked: false,
    };
  }

  function setProj(components: SectionComponent[]) {
    act(() => {
      latest!.store.setProject({ ...latest!.store.project, components });
    });
  }

  // ── Test 1: ERASE a combined section ─────────────────────────────────────
  {
    const components = [mkRect(200, 100, { x: 0, y: 0 }, 'r1'), mkRect(200, 100, { x: 100, y: 0 }, 'r2')];
    const combined = combineComponents(components, ['r1', 'r2'], 'comb1', 'Combined');
    assert.ok(combined.ok, 'combine should succeed');
    setProj(combined.components);
    await wait(20);

    check('combined section in store', latest!.store.project.components.some(c => c.combinedFrom), `count=${latest!.store.project.components.length}`);
    const totalBefore = latest!.store.project.components.length;

    // Select all and ERASE.
    act(() => { latest!.store.selectComponents(latest!.store.project.components.map(c => c.id)); });
    await wait(10);
    act(() => { latest!.cad.run('ERASE'); });
    await wait(20);

    const combinedAfter = latest!.store.project.components.filter(c => c.combinedFrom).length;
    const totalAfter = latest!.store.project.components.length;
    check('ERASE removes combined section', combinedAfter === 0, `remaining=${combinedAfter}`);
    check('ERASE reduces component count', totalAfter < totalBefore, `${totalBefore} → ${totalAfter}`);
    check('no components remain', totalAfter === 0, `remaining=${totalAfter}`);
  }

  // ── Test 2: ERASE a standalone rectangle (no regression) ─────────────────
  {
    setProj([mkRect(200, 100, { x: 0, y: 0 }, 's1')]);
    await wait(20);

    act(() => { latest!.store.selectComponents(['s1']); });
    await wait(10);
    act(() => { latest!.cad.run('ERASE'); });
    await wait(20);

    check('ERASE works on standalone rectangle', latest!.store.project.components.length === 0, `remaining=${latest!.store.project.components.length}`);
  }

  // ── Test 3: ERASE directly on associated child is blocked ────────────────
  {
    const { DEFAULT_BOLT_DEDUCTIONS } = await import('../src/engine/boltDeductions');
    // setProject runs prepareProjectGeometry → synchronizeBoltDeductions
    // creates the bolt-deduction child components.
    setProj([
      {
        ...mkRect(200, 100, { x: 0, y: 0 }, 'plate1'),
        geometry: {
          width: 200, height: 100,
          boltDeductions: { ...DEFAULT_BOLT_DEDUCTIONS, diameter: 20, count: 2, spacing: 80, edgeDistance: 40 },
        },
      },
    ]);
    await wait(20);

    const children = latest!.store.project.components.filter(c => c.parentId);
    check('bolt-deduction children created', children.length > 0, `count=${children.length}`);

    // Select only a child and try ERASE — should be blocked (child not deleted).
    act(() => { latest!.store.selectComponents([children[0].id]); });
    await wait(10);
    const countBefore = latest!.store.project.components.length;
    act(() => { latest!.cad.run('ERASE'); });
    await wait(20);
    const countAfter = latest!.store.project.components.length;
    check('ERASE blocked on associated child',
      latest!.store.project.components.some(c => c.id === children[0].id) && countAfter === countBefore,
      `child remains, count unchanged ${countBefore}→${countAfter}`);

    // Now ERASE the parent plate — children should be removed too.
    const totalBefore = latest!.store.project.components.length;
    act(() => { latest!.store.selectComponents(['plate1']); });
    await wait(10);
    act(() => { latest!.cad.run('ERASE'); });
    await wait(20);
    const totalAfter = latest!.store.project.components.length;
    check('ERASE parent removes children', totalAfter < totalBefore, `${totalBefore} → ${totalAfter}`);
    check('parent and children all removed', totalAfter === 0, `remaining=${totalAfter}`);
  }

  console.log('\nDone.');
}

main().catch(err => { console.error(err); process.exit(1); });
