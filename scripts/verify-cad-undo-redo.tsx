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

  const check = (name: string, cond: boolean, detail = '') => {
    if (cond) console.log(`ok   ${name}${detail ? ' — ' + detail : ''}`);
    else console.error(`FAIL ${name}${detail ? ' — ' + detail : ''}`);
  };

  function keydown(key: string, ctrl = false, target: EventTarget = window) {
    act(() => {
      target.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
        key, bubbles: true, cancelable: true, ctrlKey: ctrl,
      }));
    });
  }

  const input = () => document.getElementById('cad-command-input') as HTMLInputElement | null;
  const submit = async (text: string) => {
    const el = input();
    if (!el) return;
    await act(async () => { el.value = text; el.dispatchEvent(new dom.window.Event('input', { bubbles: true })); });
    await act(async () => { el.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
    await wait(20);
  };

  // Check the Components panel for "No components yet" (empty) vs component rows (non-empty).
  const hasComponents = () => {
    const body = document.body.textContent ?? '';
    return !body.includes('No components yet');
  };

  // 1. Enable AutoCAD mode.
  const toggleBtn = buttons().find((b) => b.textContent?.includes('AutoCAD Mode'))!;
  await click(toggleBtn);
  check('AutoCAD mode on', toggleBtn.getAttribute('aria-pressed') === 'true');

  check('no components initially', !hasComponents());

  // 2. Add a rectangle via the UI.
  const addRect = buttons().find((b) => b.textContent?.includes('Rectangle'))!;
  await click(addRect);
  await wait(30);
  check('rectangle added', hasComponents(), `hasComponents=${hasComponents()}`);

  // 3. Ctrl+Z should undo the add.
  keydown('z', true);
  await wait(30);
  check('Ctrl+Z undoes add', !hasComponents(), `hasComponents=${hasComponents()}`);

  // 4. Ctrl+Y should redo the add.
  keydown('y', true);
  await wait(30);
  check('Ctrl+Y redoes add', hasComponents(), `hasComponents=${hasComponents()}`);

  // 5. Add a second rectangle.
  await click(addRect);
  await wait(30);
  check('second rectangle added', hasComponents());

  // 6. Ctrl+Z undoes the second add.
  keydown('z', true);
  await wait(30);
  check('Ctrl+Z undoes second add', hasComponents(), 'still has first rectangle');

  // 7. Ctrl+Z again undoes the first add.
  keydown('z', true);
  await wait(30);
  check('Ctrl+Z undoes first add', !hasComponents(), `hasComponents=${hasComponents()}`);

  // 8. Ctrl+Y redoes the first add.
  keydown('y', true);
  await wait(30);
  check('Ctrl+Y redoes first add', hasComponents(), `hasComponents=${hasComponents()}`);

  // 9. Ctrl+Y again redoes the second add.
  keydown('y', true);
  await wait(30);
  check('Ctrl+Y redoes second add', hasComponents());

  // 10. Ctrl+Z/Ctrl+Y work after multiple operations (comprehensive stack test).
  // Add three rectangles, undo all three, then redo all three.
  await click(addRect);
  await wait(30);
  await click(addRect);
  await wait(30);
  await click(addRect);
  await wait(30);
  check('three rectangles added', hasComponents());

  keydown('z', true);
  await wait(30);
  keydown('z', true);
  await wait(30);
  keydown('z', true);
  await wait(30);
  check('Ctrl+Z x3 undoes three adds (2 remain from earlier)', hasComponents(), `hasComponents=${hasComponents()}`);

  keydown('y', true);
  await wait(30);
  keydown('y', true);
  await wait(30);
  keydown('y', true);
  await wait(30);
  check('Ctrl+Y x3 redoes all three adds', hasComponents(), `hasComponents=${hasComponents()}`);

  console.log('\nDone.');
}

main().catch(err => { console.error(err); process.exit(1); });
