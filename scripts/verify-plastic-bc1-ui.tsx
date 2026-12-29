import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';

const BC1_PATH = '/tmp/arena-coding-uploads/100m_BC1.section.json';

async function main() {
  if (!existsSync(BC1_PATH)) {
    console.log('skip verify-plastic-bc1-ui: BC1 sample not present at ' + BC1_PATH);
    return;
  }
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://localhost',
  });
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

  // 1. Open the Import dialog via the Import button in the ExportMenu.
  const importButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(b => b.textContent?.trim() === 'Import')!;
  assert.ok(importButton, 'Import button should be available');
  await act(async () => importButton.click());
  await wait();

  // 2. Provide the BC1 section JSON to the file input.
  const json = readFileSync(BC1_PATH, 'utf8');
  const fileInput = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  assert.ok(fileInput, 'Import dialog file input should be present');
  const file = new File([json], '100m_BC1.section.json', { type: 'application/json' });
  Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
  await act(async () => {
    fileInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
  await wait(30);

  // 3. Click "Import & Calculate".
  const importConfirm = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(b => b.textContent?.includes('Import & Calculate'))!;
  assert.ok(importConfirm, 'Import & Calculate button should be enabled after validation');
  await act(async () => importConfirm.click());
  await wait(30);

  // 4. Verify the plastic axes render at the centroid. BC1 is symmetric in the
  //    void band around the centroid, so yP = zP = 0: the plastic overlay lines
  //    must coincide with the centroidal lines.
  const svg = document.querySelector<SVGSVGElement>('svg.w-full.h-full')!;
  assert.ok(svg, 'canvas SVG should render');

  const plasticY = svg.querySelector<SVGLineElement>('[data-testid="axis-plastic-y"]')!;
  const plasticX = svg.querySelector<SVGLineElement>('[data-testid="axis-plastic-x"]')!;
  const centroidalY = svg.querySelector<SVGLineElement>('[data-testid="axis-centroidal-y"]')!;
  const centroidalX = svg.querySelector<SVGLineElement>('[data-testid="axis-centroidal-x"]')!;
  assert.ok(plasticY && plasticX && centroidalY && centroidalX, 'all four analysis axes should render');

  // The plastic Y axis must sit at the same x as the centroidal Y axis (yP=0).
  const plasticYX = Number(plasticY.getAttribute('x1'));
  const centroidalYX = Number(centroidalY.getAttribute('x1'));
  assert.ok(Math.abs(plasticYX - centroidalYX) < 1e-3,
    `vertical plastic axis should coincide with centroidal (yP=0): plastic=${plasticYX}, centroidal=${centroidalYX}`);

  // The plastic X axis must sit at the same y as the centroidal X axis (zP=0).
  const plasticXY = Number(plasticX.getAttribute('y1'));
  const centroidalXY = Number(centroidalX.getAttribute('y1'));
  assert.ok(Math.abs(plasticXY - centroidalXY) < 1e-3,
    `horizontal plastic axis should coincide with centroidal (zP=0): plastic=${plasticXY}, centroidal=${centroidalXY}`);

  console.log(`ok   BC1 vertical plastic axis at x=${plasticYX.toFixed(4)} (centroidal x=${centroidalYX.toFixed(4)}, yP=0)`);
  console.log(`ok   BC1 horizontal plastic axis at y=${plasticXY.toFixed(4)} (centroidal y=${centroidalXY.toFixed(4)}, zP=0)`);
  console.log('\nDone.');
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
