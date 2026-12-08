// Board layout in localStorage["lg:layout:v1"] (SPEC §4). Nothing leaves the browser.
//   { preset, layouts: { [preset]: { order: string[], sizes: { [id]: "s"|"m"|"l" } } } }
// Reads are tolerant: unknown presets, unknown card ids, duplicate ids and sizes a card does not allow are dropped,
// never thrown on. Each preset keeps its own customised layout; a preset without one uses its default.
// This step ships presets only: the UI writes `preset`. `withLayout` / `resetLayout` are the seam for the customise
// mode (reorder / resize / hide), which stores per-preset layouts through the same functions.
import { CARD_IDS, CARD_SIZES, DEFAULT_PRESET, isCardId, isPresetId, presetLayout, PRESET_IDS, type BoardLayout, type CardId, type CardSize, type PresetId } from "./presets";

export const LAYOUT_KEY = "lg:layout:v1";

export interface LayoutState {
  preset: PresetId;
  /** Only presets the user customised. */
  layouts: Partial<Record<PresetId, BoardLayout>>;
  /** True when the role was chosen (by the user, or stored before): the first-visit default may still be replaced. */
  chosen: boolean;
}

export const EMPTY_LAYOUT: LayoutState = { preset: DEFAULT_PRESET, layouts: {}, chosen: false };

function cleanLayout(x: unknown): BoardLayout | null {
  if (!x || typeof x !== "object") return null;
  const o = x as { order?: unknown; sizes?: unknown };
  if (!Array.isArray(o.order)) return null;
  const order: CardId[] = [];
  for (const id of o.order) if (isCardId(id) && !order.includes(id)) order.push(id);
  const sizes: Partial<Record<CardId, CardSize>> = {};
  if (o.sizes && typeof o.sizes === "object")
    for (const [id, s] of Object.entries(o.sizes as Record<string, unknown>))
      if (isCardId(id) && (CARD_SIZES[id] as readonly unknown[]).includes(s)) sizes[id] = s as CardSize;
  return { order, sizes };
}

/** Parse the stored value. Anything malformed falls back to the default state; valid parts are kept. */
export function parseLayout(raw: string | null): LayoutState {
  if (!raw) return EMPTY_LAYOUT;
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    return EMPTY_LAYOUT;
  }
  if (!j || typeof j !== "object" || Array.isArray(j)) return EMPTY_LAYOUT;
  const o = j as { preset?: unknown; layouts?: unknown };
  const layouts: Partial<Record<PresetId, BoardLayout>> = {};
  if (o.layouts && typeof o.layouts === "object")
    for (const p of PRESET_IDS) {
      const l = cleanLayout((o.layouts as Record<string, unknown>)[p]);
      if (l) layouts[p] = l;
    }
  const known = isPresetId(o.preset);
  return { preset: known ? (o.preset as PresetId) : DEFAULT_PRESET, layouts, chosen: known };
}

/** What is written back: no derived fields. */
export const serializeLayout = (s: LayoutState): string => JSON.stringify({ preset: s.preset, layouts: s.layouts });

/** The layout the board renders for a preset: the user's customised one if stored, else the preset default. */
export function resolveLayout(s: LayoutState, preset: PresetId = s.preset): BoardLayout {
  return s.layouts[preset] ?? presetLayout(preset);
}

/** Known cards that are not on the board of this layout (the customise tray; cards new in a release land here). */
export function hiddenCards(layout: BoardLayout): CardId[] {
  return CARD_IDS.filter((id) => !layout.order.includes(id));
}

/** Switching a preset never destroys a customised layout: only `preset` changes. */
export function withPreset(s: LayoutState, preset: PresetId): LayoutState {
  return s.preset === preset && s.chosen ? s : { ...s, preset, chosen: true };
}

/** Customise seam: store a layout for one preset (validated the same way as a read). */
export function withLayout(s: LayoutState, preset: PresetId, layout: BoardLayout): LayoutState {
  const clean = cleanLayout(layout);
  return clean ? { ...s, layouts: { ...s.layouts, [preset]: clean } } : s;
}

/** Customise seam: "Reset preset". */
export function resetLayout(s: LayoutState, preset: PresetId): LayoutState {
  if (!s.layouts[preset]) return s;
  const layouts = { ...s.layouts };
  delete layouts[preset];
  return { ...s, layouts };
}
