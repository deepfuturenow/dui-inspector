/**
 * Core introspection engine — discovers and inspects DUI components.
 */

import type {
  CatalogEntry,
  ComponentInspection,
  EventInfo,
  PageInspection,
  PropertyInfo,
  PropertySchema,
  TokenInfo,
  SlotInfo,
  PartInfo,
} from "./types.ts";
import { analyzeStyleLayers } from "./style-layers.ts";
import { stableSelector, readablePath } from "./selector.ts";

/**
 * Registry of tag names captured by intercepting customElements.define().
 * Populated by installDefineInterceptor() — called once at inspector init.
 */
const registeredTags = new Set<string>();
let interceptorInstalled = false;

/**
 * Monkey-patches customElements.define() to record every tag registration.
 * Must be called early (before component imports) to capture all tags.
 * Safe to call multiple times — only installs once.
 */
export function installDefineInterceptor(): void {
  if (interceptorInstalled) return;
  interceptorInstalled = true;

  const originalDefine = customElements.define.bind(customElements);
  customElements.define = function (
    name: string,
    constructor: CustomElementConstructor,
    options?: ElementDefinitionOptions,
  ) {
    registeredTags.add(name.toLowerCase());
    return originalDefine(name, constructor, options);
  };

  // Also capture any tags that were registered *before* the interceptor.
  // Walk existing DOM to find rendered dui-* elements (fallback).
  const existing = discoverComponents("dui-");
  for (const el of existing) {
    registeredTags.add(el.tagName.toLowerCase());
  }
}

/** Recursively find all elements matching a prefix, traversing into shadow roots. */
export function discoverComponents(prefix = "dui-"): HTMLElement[] {
  const results: HTMLElement[] = [];

  function walk(root: Document | ShadowRoot): void {
    for (const el of root.querySelectorAll<HTMLElement>("*")) {
      if (el.tagName.toLowerCase().startsWith(prefix) && el.shadowRoot) {
        results.push(el);
      }
      if (el.shadowRoot) {
        walk(el.shadowRoot);
      }
    }
  }

  walk(document);
  return results;
}

/** Try to resolve a hex color string from a computed CSS value. */
function tryResolveHex(value: string): string | undefined {
  const rgbMatch = value.match(
    /rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/,
  );
  if (rgbMatch) {
    const [, r, g, b] = rgbMatch;
    const hex = `#${[r, g, b].map((c) => Number(c).toString(16).padStart(2, "0")).join("")}`;
    return hex;
  }
  if (/^#[0-9a-f]{3,8}$/i.test(value.trim())) {
    return value.trim();
  }
  return undefined;
}

/** Get the first named class in the prototype chain (skips anonymous themed subclass). */
function getClassName(el: HTMLElement): string {
  let proto = Object.getPrototypeOf(el);
  while (proto && proto !== HTMLElement.prototype) {
    if (proto.constructor.name && proto.constructor.name !== "") {
      return proto.constructor.name;
    }
    proto = Object.getPrototypeOf(proto);
  }
  return "Unknown";
}

/** Read Lit's elementProperties to extract property metadata. */
function getProperties(el: HTMLElement): PropertyInfo[] {
  const ctor = el.constructor as any;
  const elementProps: Map<string, any> | undefined = ctor.elementProperties;
  if (!elementProps) return [];

  const result: PropertyInfo[] = [];
  for (const [name, options] of elementProps) {
    if (typeof name === "symbol") continue;

    const value = (el as any)[name];
    const type = options.type?.name ?? typeof value;
    const reflect = options.reflect ?? false;
    const attribute = options.attribute !== undefined
      ? options.attribute
      : (reflect ? name : false);

    result.push({ name, value, type, reflect, attribute });
  }
  return result;
}

/** Scan shadow stylesheets for CSS custom properties and resolve their values. */
function getTokens(el: HTMLElement): TokenInfo[] {
  const root = el.shadowRoot;
  if (!root) return [];

  const tokenNames = new Set<string>();
  for (const sheet of root.adoptedStyleSheets) {
    try {
      for (const rule of sheet.cssRules) {
        if (rule instanceof CSSStyleRule) {
          const text = rule.cssText;
          const matches = text.matchAll(/var\(\s*(--[\w-]+)/g);
          for (const match of matches) {
            tokenNames.add(match[1]);
          }
        }
      }
    } catch {
      // Cross-origin
    }
  }

  const computed = getComputedStyle(el);
  const tokens: TokenInfo[] = [];

  for (const name of [...tokenNames].sort()) {
    const computedValue = computed.getPropertyValue(name).trim();
    if (!computedValue) continue;

    const token: TokenInfo = {
      name,
      specified: name,
      computed: computedValue,
    };

    const hex = tryResolveHex(computedValue);
    if (hex) token.hex = hex;

    tokens.push(token);
  }

  return tokens;
}

/**
 * Detect events the component dispatches.
 * Scans the prototype's method source for dispatchEvent calls with
 * identifiable event type strings.
 */
function getEvents(el: HTMLElement): EventInfo[] {
  const events: EventInfo[] = [];
  const seen = new Set<string>();

  // 1. Check on* attribute event handlers
  for (const attr of el.attributes) {
    if (attr.name.startsWith("on")) {
      const name = attr.name.slice(2);
      if (!seen.has(name)) {
        seen.add(name);
        events.push({ name, source: "attribute" });
      }
    }
  }

  // 2. Use Chrome DevTools getEventListeners() if available
  const getEventListeners = (window as any).getEventListeners;
  if (typeof getEventListeners === "function") {
    try {
      const listeners = getEventListeners(el) as Record<string, unknown[]>;
      for (const eventName of Object.keys(listeners)) {
        if (!seen.has(eventName)) {
          seen.add(eventName);
          events.push({ name: eventName, source: "addEventListener" });
        }
      }
    } catch {
      // Not in DevTools context
    }
  }

  // 3. Scan prototype methods for dispatchEvent calls to find events the component fires
  let proto = Object.getPrototypeOf(el);
  while (proto && proto !== HTMLElement.prototype) {
    const descriptors = Object.getOwnPropertyDescriptors(proto);
    for (const [, desc] of Object.entries(descriptors)) {
      if (typeof desc.value === "function") {
        const src = desc.value.toString();
        // Match: dispatchEvent(new CustomEvent("event-name" or dispatchEvent(someEvent(
        const matches = src.matchAll(/new\s+CustomEvent\(["']([\w-]+)["']/g);
        for (const m of matches) {
          if (!seen.has(m[1])) {
            seen.add(m[1]);
            events.push({ name: m[1], source: "dispatches" });
          }
        }
      }
    }
    proto = Object.getPrototypeOf(proto);
  }

  return events.sort((a, b) => a.name.localeCompare(b.name));
}

/** Get slot info from the shadow root. */
function getSlots(el: HTMLElement): SlotInfo[] {
  const root = el.shadowRoot;
  if (!root) return [];

  const slots = root.querySelectorAll("slot");
  return Array.from(slots).map((slot) => ({
    name: slot.name || "(default)",
    assignedNodes: slot.assignedNodes({ flatten: true }).length,
  }));
}

/** Get CSS parts from the shadow root. */
function getParts(el: HTMLElement): PartInfo[] {
  const root = el.shadowRoot;
  if (!root) return [];

  const partEls = root.querySelectorAll("[part]");
  const parts: PartInfo[] = [];
  for (const partEl of partEls) {
    const partAttr = partEl.getAttribute("part");
    if (partAttr) {
      for (const name of partAttr.split(/\s+/)) {
        parts.push({ name, tagName: partEl.tagName.toLowerCase() });
      }
    }
  }
  return parts;
}

/** Build a short summary of the shadow DOM structure. */
function shadowSummary(el: HTMLElement): string {
  const root = el.shadowRoot;
  if (!root) return "(no shadow root)";

  const childCount = root.children.length;
  const slotCount = root.querySelectorAll("slot").length;
  const partCount = root.querySelectorAll("[part]").length;
  return `${childCount} children, ${slotCount} slots, ${partCount} parts`;
}

/** Inspect a single DUI element. Returns plain JSON (no DOM refs). */
export function inspectElement(el: HTMLElement): ComponentInspection {
  return {
    tagName: el.tagName.toLowerCase(),
    className: getClassName(el),
    selector: stableSelector(el),
    path: readablePath(el),
    events: getEvents(el),
    properties: getProperties(el),
    tokens: getTokens(el),
    styleLayers: analyzeStyleLayers(el),
    slots: getSlots(el),
    parts: getParts(el),
    shadowSummary: shadowSummary(el),
  };
}

/**
 * Build a catalog of all registered custom elements matching a prefix.
 * Discovers tags from three sources:
 *   1. DOM instances (components currently rendered on the page)
 *   2. Intercepted customElements.define() calls (components registered at any time)
 *   3. Direct customElements.get() check for all known tags
 */
export function buildCatalog(prefix = "dui-"): CatalogEntry[] {
  const catalog: CatalogEntry[] = [];

  // Source 1: DOM instances
  const knownTags = new Set<string>();
  const instances = discoverComponents(prefix);
  for (const el of instances) {
    knownTags.add(el.tagName.toLowerCase());
  }

  // Source 2: Intercepted registrations
  for (const tag of registeredTags) {
    if (tag.startsWith(prefix)) {
      knownTags.add(tag);
    }
  }

  for (const tagName of [...knownTags].sort()) {
    const ctor = customElements.get(tagName) as any;
    if (!ctor) continue;

    const entry: CatalogEntry = {
      tagName,
      properties: [],
      slots: [],
      parts: [],
    };

    // Extract property schemas from Lit's elementProperties
    const elementProps: Map<string, any> | undefined = ctor.elementProperties;
    if (elementProps) {
      for (const [name, options] of elementProps) {
        if (typeof name === "symbol") continue;
        entry.properties.push({
          name,
          type: options.type?.name ?? "unknown",
          default: undefined,
          reflect: options.reflect ?? false,
          attribute: options.attribute !== undefined
            ? options.attribute
            : (options.reflect ? name : false),
        });
      }
    }

    // Try to extract slots and parts from a temporary instance
    try {
      const tempEl = document.createElement(tagName);
      // Append briefly to trigger rendering
      const fragment = document.createDocumentFragment();
      fragment.appendChild(tempEl);

      // Give Lit a microtask to render
      if (tempEl.shadowRoot) {
        const slotEls = tempEl.shadowRoot.querySelectorAll("slot");
        entry.slots = Array.from(slotEls).map((s) => s.name || "(default)");

        const partEls = tempEl.shadowRoot.querySelectorAll("[part]");
        for (const p of partEls) {
          const partAttr = p.getAttribute("part");
          if (partAttr) entry.parts.push(...partAttr.split(/\s+/));
        }
      }
    } catch {
      // Some components may fail to render without context
    }

    catalog.push(entry);
  }

  return catalog;
}

/** Inspect all components matching a prefix on the page. */
export function inspectPage(prefix = "dui-"): PageInspection {
  const elements = discoverComponents(prefix);
  return {
    timestamp: new Date().toISOString(),
    themeMode: document.documentElement.dataset.theme ?? "unknown",
    componentCount: elements.length,
    components: elements.map(inspectElement),
    catalog: buildCatalog(prefix),
  };
}
