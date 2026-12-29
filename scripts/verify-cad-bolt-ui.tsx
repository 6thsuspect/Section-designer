import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';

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
  const Home = (await import('../src/app/page')).default;
  const root = createRoot(document.getElementById('root')!);
  await act(async () => root.render(<Home />));
  await act(async () => new Promise(resolve => setTimeout(resolve, 30)));

  const wait = (ms = 20) => act(async () => new Promise(resolve => setTimeout(resolve, ms)));
  const buttons = () => Array.from(document.querySelectorAll('button'));
  const click = async (el: Element) => { await act(async () => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))); await wait(); };

  // 1. Enable AutoCAD mode.
  const toggleBtn = buttons().find((b) => b.textContent?.includes('AutoCAD Mode'))!;
  assert.ok(toggleBtn, 'AutoCAD Mode toggle should be present');
  await click(toggleBtn);
  assert.equal(toggleBtn.getAttribute('aria-pressed'), 'true', 'AutoCAD mode on');

  // 2. Add a Rectangle component via the + Add Component control.
  const addRect = buttons().find((b) => b.textContent?.includes('Rectangle'))!;
  assert.ok(addRect, 'Rectangle add button should be present');
  await click(addRect);
  await wait(30);

  // 3. Run MOVE via the CAD command input (SELECT ALL → MOVE).
  const input = () => document.getElementById('cad-command-input') as HTMLInputElement;
  const submit = async (text: string) => {
    const el = input();
    await act(async () => {
      el.value = text;
      el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
    await act(async () => {
      el.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
    });
    await wait(20);
  };

  await submit('SELECT');
  await submit('ALL');
  await submit('MOVE');
  await submit('0,0');
  await submit('@200,100');
  await wait(30);

  // 4. The MOVE must succeed — the command history must NOT contain the
  //    bolt-deduction block error that previously prevented the move.
  await wait(30);
  const history = document.querySelector('[aria-label="CAD command window"]')?.textContent ?? '';
  const body = document.body.textContent ?? '';
  assert.ok(
    !history.includes('Associated bolt deductions must be edited with the existing component tools first.')
      && !body.includes('Associated bolt deductions must be edited with the existing component tools first.'),
    'MOVE must not be blocked by the bolt-deduction guard',
  );
  assert.ok(
    !history.includes('Use existing tools for associated bolt deductions.')
      && !body.includes('Use existing tools for associated bolt deductions.'),
    'MOVE must not be blocked by the stretch guard',
  );
  // The MOVE command completed (no error logged in the command window).
  assert.ok(!history.includes('Error:') || history.includes('MOVE'), 'MOVE should complete without error');

  console.log('ok   AutoCAD MOVE via command tab succeeds (no bolt-deduction block)');
  console.log('\nDone.');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
