/**
 * Style layer analysis — maps adoptedStyleSheets to named layers.
 *
 * Styles are composed by position in the adopted stylesheets array:
 *   [0] base-reset   — reset + host defaults
 *   [1] structural   — primitive's own layout CSS
 *   [2] component    — aesthetic styles from the styled component
 *
 * Works with any component library that follows this convention.
 */

import type { StyleLayerInfo } from "./types.ts";

const LAYER_NAMES = [
  "base-reset",
  "structural",
  "component",
];

/** Extract CSS property names from a stylesheet's rules. */
function extractProperties(sheet: CSSStyleSheet): string[] {
  const props = new Set<string>();
  try {
    for (const rule of sheet.cssRules) {
      if (rule instanceof CSSStyleRule) {
        for (let i = 0; i < rule.style.length; i++) {
          props.add(rule.style[i]);
        }
      }
    }
  } catch {
    // Cross-origin sheets may throw
  }
  return [...props].sort();
}

/** Map an element's shadow root adopted stylesheets to named layers. */
export function analyzeStyleLayers(el: HTMLElement): StyleLayerInfo[] {
  const root = el.shadowRoot;
  if (!root) return [];

  const sheets = root.adoptedStyleSheets;
  return sheets.map((sheet, i) => ({
    layer: i < LAYER_NAMES.length ? LAYER_NAMES[i] : `layer-${i}`,
    properties: extractProperties(sheet),
  }));
}
