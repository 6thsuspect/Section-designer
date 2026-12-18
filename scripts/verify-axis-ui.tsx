import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';

async function main() {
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
      value: class {
        observe() {}
        disconnect() {}
      },
    },
    requestAnimationFrame: {
      value: (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0),
    },
    cancelAnimationFrame: { value: (id: number) => clearTimeout(id) },
  });

  const { createRoot } = await import('react-dom/client');
  const Home = (await import('../src/app/page')).default;
  const root = createRoot(document.getElementById('root')!);
  await act(async () => root.render(<Home />));
  await act(async () => new Promise(resolve => setTimeout(resolve, 15)));

  const axesToggle = document.querySelector<HTMLButtonElement>('[aria-label="Toggle all canvas axes"]')!;
  const svg = document.querySelector<SVGSVGElement>('svg.w-full.h-full')!;
  assert.ok(axesToggle, 'toolbar should expose the all-axes toggle');
  assert.equal(axesToggle.getAttribute('aria-pressed'), 'true');
  assert.ok(svg.querySelector('[data-testid="canvas-origin-axes"]'));
  const emptyXAxis = svg.querySelector<SVGLineElement>('[data-testid="canvas-origin-axis-x"]')!;
  assert.equal(Number(emptyXAxis.getAttribute('x1')), -1000, 'empty-canvas X axis has a finite default extent');
  assert.equal(Number(emptyXAxis.getAttribute('x2')), 1000, 'empty-canvas X axis has a finite default extent');

  await act(async () => axesToggle.click());
  assert.equal(axesToggle.getAttribute('aria-pressed'), 'false');
  assert.equal(svg.querySelector('[data-testid="canvas-origin-axes"]'), null);
  await act(async () => axesToggle.click());

  const rectangleButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.includes('Rectangle'));
  assert.ok(rectangleButton, 'section component controls should be available');
  await act(async () => rectangleButton.click());
  await act(async () => new Promise(resolve => setTimeout(resolve, 15)));

  assert.ok(svg.querySelector('[data-testid="canvas-analysis-axes"]'));
  assert.equal(svg.querySelectorAll('[data-axis-kind="centroidal"]').length, 2);
  assert.equal(svg.querySelectorAll('[data-axis-kind="plastic"]').length, 2);
  assert.equal(svg.querySelectorAll('[data-axis-kind="elastic-reference"]').length, 2);
  for (const label of ['x', 'y', 'u', 'v']) {
    assert.ok(svg.querySelector(`[data-testid="axis-label-${label}"]`), `${label.toUpperCase()} label should be visible`);
  }
  const xAxis = svg.querySelector<SVGLineElement>('[data-testid="axis-centroidal-x"]')!;
  assert.equal(Number(xAxis.getAttribute('x1')), -1100, 'X axis begins 1000 px before the section extreme');
  assert.equal(Number(xAxis.getAttribute('x2')), 1100, 'X axis ends 1000 px beyond the section extreme');
  const originXAxis = svg.querySelector<SVGLineElement>('[data-testid="canvas-origin-axis-x"]')!;
  assert.equal(Number(originXAxis.getAttribute('x1')), -1100, 'origin X axis is finite too');
  assert.equal(Number(originXAxis.getAttribute('x2')), 1100, 'origin X axis ends at its finite section-relative limit');
  const legend = document.querySelector<HTMLElement>('[data-testid="axis-legend"]')!;
  assert.ok(legend.textContent?.includes('Centroidal axes'));
  assert.ok(legend.textContent?.includes('Plastic neutral axis'));
  assert.ok(legend.textContent?.includes('Elastic neutral axis'));

  await act(async () => axesToggle.click());
  assert.equal(svg.querySelector('[data-testid="canvas-origin-axes"]'), null);
  assert.equal(svg.querySelector('[data-testid="canvas-analysis-axes"]'), null);
  assert.equal(svg.querySelector('[data-testid="axis-label-x"]'), null);
  assert.equal(svg.querySelector('[data-testid="axis-label-u"]'), null);
  assert.equal(document.querySelector('[data-testid="axis-legend"]'), null);

  await act(async () => root.unmount());
  dom.window.close();
  console.log('Canvas axis UI checks passed: overlays, legend, and all-axes toggle.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
