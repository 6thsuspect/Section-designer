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
  const plasticXPoint = svg.querySelector<SVGGElement>('[data-testid="axis-point-plastic-x"]')!;
  const plasticYPoint = svg.querySelector<SVGGElement>('[data-testid="axis-point-plastic-y"]')!;
  const elasticPoint = svg.querySelector<SVGGElement>('[data-testid="axis-point-elastic-reference"]')!;
  assert.ok(plasticXPoint, 'horizontal plastic neutral axis should have a point marker');
  assert.ok(plasticYPoint, 'vertical plastic neutral axis should have a point marker');
  assert.ok(elasticPoint, 'elastic reference axes should have a point marker');
  assert.equal(svg.querySelectorAll('[data-axis-point-kind="plastic"]').length, 2);
  assert.equal(svg.querySelectorAll('[data-axis-point-kind="elastic"]').length, 1);
  const plasticXAxis = svg.querySelector<SVGLineElement>('[data-testid="axis-plastic-x"]')!;
  const plasticYAxis = svg.querySelector<SVGLineElement>('[data-testid="axis-plastic-y"]')!;
  assert.equal(Number(plasticXPoint.getAttribute('data-point-y')), Number(plasticXAxis.getAttribute('y1')),
    'plastic X marker lies on its neutral axis');
  assert.equal(Number(plasticYPoint.getAttribute('data-point-x')), Number(plasticYAxis.getAttribute('x1')),
    'plastic Y marker lies on its neutral axis');
  for (const label of ['x', 'y', 'u', 'v']) {
    assert.ok(svg.querySelector(`[data-testid="axis-label-${label}"]`), `${label.toUpperCase()} label should be visible`);
  }
  const xAxis = svg.querySelector<SVGLineElement>('[data-testid="axis-centroidal-x"]')!;
  assert.equal(Number(xAxis.getAttribute('x1')), -108, 'X axis stops just beyond the section boundary');
  assert.equal(Number(xAxis.getAttribute('x2')), 108, 'X axis stops just beyond the section boundary');
  const originXAxis = svg.querySelector<SVGLineElement>('[data-testid="canvas-origin-axis-x"]')!;
  assert.equal(Number(originXAxis.getAttribute('x1')), -108, 'origin X axis stays close to the section edge');
  assert.equal(Number(originXAxis.getAttribute('x2')), 108, 'origin X axis stays close to the section edge');
  const legend = document.querySelector<HTMLElement>('[data-testid="axis-legend"]')!;
  assert.ok(legend.textContent?.includes('Centroidal axes'));
  assert.ok(legend.textContent?.includes('Plastic neutral axis'));
  assert.ok(legend.textContent?.includes('Elastic neutral axis'));

  const markerX = Number(plasticXPoint.getAttribute('data-point-x'));
  const markerY = Number(plasticXPoint.getAttribute('data-point-y'));
  // The mocked SVG has a zero-sized client rect, so screen coordinates map
  // directly to its local coordinates in this DOM regression.
  await act(async () => {
    svg.dispatchEvent(new dom.window.MouseEvent('pointermove', {
      bubbles: true,
      clientX: markerX,
      clientY: -markerY,
    }));
  });
  const pointHover = svg.querySelector<SVGGElement>('[data-testid="reference-point-hover"]');
  assert.ok(pointHover, 'hovering a neutral-axis point should show reference-point dimensions');
  assert.match(pointHover.getAttribute('data-point-labels') ?? '', /Plastic neutral axis X/);
  assert.match(pointHover.getAttribute('data-point-labels') ?? '', /Plastic neutral axis Y/);
  assert.match(pointHover.getAttribute('data-point-labels') ?? '', /Elastic neutral axis reference/);
  assert.equal(pointHover.querySelectorAll('[data-point-hover-label]').length, 3,
    'hover details label each coincident neutral-axis point without duplicating the centroid label');
  assert.ok(svg.querySelector('[data-testid="cg-dimensions"]'), 'coincident centroidal hover remains available');
  for (const marker of [plasticXPoint, plasticYPoint, elasticPoint]) {
    assert.equal(marker.getAttribute('data-hovered'), 'true', 'coincident neutral-axis markers highlight on hover');
  }
  await act(async () => {
    svg.dispatchEvent(new dom.window.MouseEvent('pointermove', { bubbles: true, clientX: 1000, clientY: 1000 }));
  });
  assert.equal(svg.querySelector('[data-testid="reference-point-hover"]'), null, 'point-hover details clear when the cursor moves away from the reference point');

  const triangleButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.includes('Triangle'));
  assert.ok(triangleButton, 'an asymmetric section can be added for independent marker hover coverage');
  await act(async () => triangleButton.click());
  await act(async () => new Promise(resolve => setTimeout(resolve, 15)));
  const offsetPlasticPoint = svg.querySelector<SVGGElement>('[data-testid="axis-point-plastic-x"]')!;
  const offsetElasticPoint = svg.querySelector<SVGGElement>('[data-testid="axis-point-elastic-reference"]')!;
  assert.ok(Math.abs(Number(offsetPlasticPoint.getAttribute('data-point-y')) - Number(offsetElasticPoint.getAttribute('data-point-y'))) > 0.25,
    'an asymmetric plastic neutral-axis point is distinct from the elastic reference');
  const offsetX = Number(offsetPlasticPoint.getAttribute('data-point-x'));
  const offsetY = Number(offsetPlasticPoint.getAttribute('data-point-y'));
  await act(async () => {
    svg.dispatchEvent(new dom.window.MouseEvent('pointermove', {
      bubbles: true,
      clientX: offsetX,
      clientY: -offsetY,
    }));
  });
  const offsetHover = svg.querySelector<SVGGElement>('[data-testid="reference-point-hover"]');
  assert.equal(offsetHover?.getAttribute('data-point-id'), 'plastic-x', 'hover resolves to the nearest distinct plastic point');
  assert.ok(offsetHover?.querySelector('[data-point-hover-label="Plastic neutral axis X"]'));

  await act(async () => axesToggle.click());
  assert.equal(svg.querySelector('[data-testid="canvas-origin-axes"]'), null);
  assert.equal(svg.querySelector('[data-testid="canvas-analysis-axes"]'), null);
  assert.equal(svg.querySelector('[data-testid="axis-label-x"]'), null);
  assert.equal(svg.querySelector('[data-testid="axis-label-u"]'), null);
  assert.equal(svg.querySelector('[data-testid="axis-point-plastic-x"]'), null);
  assert.equal(svg.querySelector('[data-testid="axis-point-elastic-reference"]'), null);
  assert.equal(svg.querySelector('[data-testid="reference-point-hover"]'), null);
  assert.equal(document.querySelector('[data-testid="axis-legend"]'), null);

  await act(async () => root.unmount());
  dom.window.close();
  console.log('Canvas axis UI checks passed: overlays, legend, and all-axes toggle.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
