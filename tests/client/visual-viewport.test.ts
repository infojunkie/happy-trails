import assert from 'node:assert/strict';
import test from 'node:test';
import {
  fixedBottomPlacement,
  type VisualViewportMetrics,
} from '../../src/client/visualViewport.js';

function metrics(
  overrides: Partial<VisualViewportMetrics> = {},
): VisualViewportMetrics {
  return {
    layoutWidth: 800,
    layoutHeight: 1180,
    offsetLeft: 0,
    offsetTop: 0,
    width: 800,
    height: 1180,
    ...overrides,
  };
}

test('fixedBottomPlacement leaves the CSS placement alone when viewports match', () => {
  assert.deepEqual(fixedBottomPlacement(metrics()), {
    left: 0,
    width: 800,
    bottom: 0,
    adjusted: false,
  });
});

test('fixedBottomPlacement insets a footer when the layout viewport expands', () => {
  // Horizontal overflow expanded the layout viewport to 980x1446 while the
  // visible viewport stayed at 800x1180 (same aspect ratio, anchored top-left).
  assert.deepEqual(
    fixedBottomPlacement(
      metrics({ layoutWidth: 980, layoutHeight: 1446 }),
    ),
    { left: 0, width: 800, bottom: 266, adjusted: true },
  );
});

test('fixedBottomPlacement follows a panned or pinch-zoomed visual viewport', () => {
  assert.deepEqual(
    fixedBottomPlacement(
      metrics({
        layoutWidth: 800,
        layoutHeight: 1180,
        offsetLeft: 40,
        offsetTop: 120,
        width: 400,
        height: 590,
      }),
    ),
    { left: 40, width: 400, bottom: 470, adjusted: true },
  );
});
