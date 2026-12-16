/** Visible viewport rectangle relative to the layout viewport. */
export interface VisualViewportMetrics {
  layoutWidth: number;
  layoutHeight: number;
  offsetLeft: number;
  offsetTop: number;
  width: number;
  height: number;
}

export interface FixedBottomPlacement {
  left: number;
  width: number;
  bottom: number;
  /** True when the visual viewport is inset from the layout viewport. */
  adjusted: boolean;
}

const EPSILON = 0.5;

/**
 * Compute the fixed-element placement that keeps a bottom bar inside the
 * visible viewport. Mobile browsers can expand the layout viewport when page
 * content overflows horizontally; CSS `position: fixed; bottom: 0` then anchors
 * to the expanded layout viewport and leaves the bar off-screen. Inset values
 * come from `window.visualViewport` (offset and size in layout CSS pixels).
 */
export function fixedBottomPlacement(
  metrics: VisualViewportMetrics,
): FixedBottomPlacement {
  const bottom = Math.max(
    0,
    metrics.layoutHeight - (metrics.offsetTop + metrics.height),
  );
  const left = Math.max(0, metrics.offsetLeft);
  const width = Math.max(0, metrics.width);
  const adjusted =
    bottom > EPSILON ||
    left > EPSILON ||
    width < metrics.layoutWidth - EPSILON;
  if (!adjusted) {
    return { left: 0, width: metrics.layoutWidth, bottom: 0, adjusted: false };
  }
  return { left, width, bottom, adjusted: true };
}
