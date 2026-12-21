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
  assert.ok(svg.querySelector('[data-testid="centroid-marker"]'), 'the original centroid marker remains visible');
  assert.equal(svg.querySelectorAll('[data-testid^="axis-point-"]').length, 0,
    'plastic and elastic neutral axes are hovered as lines, not given separate point markers');
  const plasticXAxis = svg.querySelector<SVGLineElement>('[data-testid="axis-plastic-x"]')!;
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

  const dispatchHover = async (x: number, y: number) => {
    // The mocked SVG has a zero-sized client rect, so world coordinates map
    // directly to screen coordinates in this DOM regression.
    await act(async () => {
      svg.dispatchEvent(new dom.window.MouseEvent('pointermove', {
        bubbles: true,
        clientX: x,
        clientY: -y,
      }));
    });
  };
  const centroidCircle = svg.querySelector<SVGCircleElement>('[data-testid="centroid-marker"] circle')!;
  await dispatchHover(Number(centroidCircle.getAttribute('cx')), Number(centroidCircle.getAttribute('cy')));
  assert.ok(svg.querySelector('[data-testid="cg-dimensions"]'), 'the centroid point keeps its original hover dimensions');
  assert.equal(svg.querySelector('[data-testid="axis-line-hover"]'), null, 'centroid hover takes priority at the axes intersection');

  const linePoint = (line: SVGLineElement, t: number) => ({
    x: Number(line.getAttribute('x1')) + (Number(line.getAttribute('x2')) - Number(line.getAttribute('x1'))) * t,
    y: Number(line.getAttribute('y1')) + (Number(line.getAttribute('y2')) - Number(line.getAttribute('y1'))) * t,
  });
  const plasticHoverPoint = linePoint(plasticXAxis, 0.75);
  await dispatchHover(plasticHoverPoint.x, plasticHoverPoint.y);
  const plasticHover = svg.querySelector<SVGGElement>('[data-testid="axis-line-hover"]');
  assert.match(plasticHover?.getAttribute('data-axis-ids') ?? '', /plastic-x/, 'hover resolves directly to a plastic axis line');
  assert.match(plasticHover?.getAttribute('data-axis-ids') ?? '', /principal-u/, 'coincident elastic reference is included in line hover');
  assert.match(plasticHover?.getAttribute('data-axis-labels') ?? '', /Plastic neutral axis X/);
  assert.match(plasticHover?.getAttribute('data-axis-labels') ?? '', /Elastic neutral axis reference U/);
  assert.ok(svg.querySelector('[data-testid="axis-line-dimensions"]'), 'hovering an analysis axis shows edge dimensions');
  assert.ok(svg.querySelector('[data-testid="cg-dimensions"]') === null, 'axis-line hover does not replace centroid hover away from its point');

  await dispatchHover(1000, -1000);
  assert.equal(svg.querySelector('[data-testid="axis-line-hover"]'), null, 'axis hover details clear when the cursor leaves the axis aperture');
  assert.equal(svg.querySelector('[data-testid="cg-dimensions"]'), null);

  const triangleButton = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find(button => button.textContent?.includes('Triangle'));
  assert.ok(triangleButton, 'an asymmetric section can be added for independent axis-hover coverage');
  await act(async () => triangleButton.click());
  await act(async () => new Promise(resolve => setTimeout(resolve, 15)));
  const offsetPlasticX = svg.querySelector<SVGLineElement>('[data-testid="axis-plastic-x"]')!;
  const elasticReferenceLines = [...svg.querySelectorAll<SVGLineElement>('[data-axis-kind="elastic-reference"]')];
  const horizontalElasticLine = elasticReferenceLines.find(line =>
    Math.abs(Number(line.getAttribute('y1')) - Number(line.getAttribute('y2'))) < 1e-6,
  );
  assert.ok(horizontalElasticLine, 'an elastic reference axis should remain available');
  assert.ok(Math.abs(Number(offsetPlasticX.getAttribute('y1')) - Number(horizontalElasticLine.getAttribute('y1'))) > 0.25,
    'plastic and elastic axes are distinct for the asymmetric section');

  const distinctPlasticPoint = linePoint(offsetPlasticX, 0.75);
  await dispatchHover(distinctPlasticPoint.x, distinctPlasticPoint.y);
  const distinctPlasticHover = svg.querySelector<SVGGElement>('[data-testid="axis-line-hover"]');
  assert.equal(distinctPlasticHover?.getAttribute('data-axis-id'), 'plastic-x', 'plastic line hover selects the offset plastic neutral axis');
  assert.match(distinctPlasticHover?.getAttribute('data-axis-labels') ?? '', /Plastic neutral axis X/);
  assert.ok(distinctPlasticHover?.querySelector('[data-axis-hover-label="Plastic neutral axis X"]'));

  const distinctElasticPoint = linePoint(horizontalElasticLine, 0.75);
  await dispatchHover(distinctElasticPoint.x, distinctElasticPoint.y);
  const distinctElasticHover = svg.querySelector<SVGGElement>('[data-testid="axis-line-hover"]');
  assert.equal(distinctElasticHover?.getAttribute('data-axis-id'), 'principal-u', 'elastic line hover selects the elastic reference axis');
  assert.match(distinctElasticHover?.getAttribute('data-axis-labels') ?? '', /Elastic neutral axis reference U/);
  assert.ok(distinctElasticHover?.querySelector('[data-axis-hover-label="Elastic neutral axis reference U"]'));

  await act(async () => axesToggle.click());
  assert.equal(svg.querySelector('[data-testid="canvas-origin-axes"]'), null);
  assert.equal(svg.querySelector('[data-testid="canvas-analysis-axes"]'), null);
  assert.equal(svg.querySelector('[data-testid="axis-label-x"]'), null);
  assert.equal(svg.querySelector('[data-testid="axis-label-u"]'), null);
  assert.equal(svg.querySelector('[data-testid="centroid-marker"]'), null);
  assert.equal(svg.querySelector('[data-testid="axis-line-hover"]'), null);
  assert.equal(document.querySelector('[data-testid="axis-legend"]'), null);

  await act(async () => root.unmount());
  dom.window.close();
  console.log('Canvas axis UI checks passed: overlays, line/centroid hover, legend, and all-axes toggle.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
