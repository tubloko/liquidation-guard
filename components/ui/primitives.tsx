// Small UI primitives (docs/ui-components.md): typed variants over the classes in app/globals.css. Callers pass
// props and, for layout only (margin, padding, grid placement), a className; they never write the raw classes.
import type { ComponentPropsWithRef, ReactNode } from "react";
import { TLink } from "./RouteTransition";
import type { RiskLevel } from "./risk";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

// ---- Chip: a small neutral label (static), or a small inline action (ChipButton) ---------------------------------
export function Chip({ className, ...rest }: ComponentPropsWithRef<"span">) {
  return <span className={cx("chip", className)} {...rest} />;
}
/** `level` tints the chip with a risk colour (the market pulse in the header); its text stays ink. */
export function ChipButton({ className, level, ...rest }: { level?: RiskLevel } & ComponentPropsWithRef<"button">) {
  return <button className={cx("chip", className)} data-level={level} {...rest} />;
}

// ---- Badge: a state the user must notice. level sets the colour (data-level); none = neutral (muted) -------------
export function Badge({ level, className, ...rest }: { level?: RiskLevel } & ComponentPropsWithRef<"span">) {
  return <span className={cx("badge", className)} data-level={level} {...rest} />;
}

// ---- LevelBox: a box that carries a risk level — a level-coloured state outline and tint (.lvl-box). One of the
//   strokes UI-RULES allows ("a state outline that carries meaning"). Radius and padding come from the caller.
export function LevelBox({ as = "div", level, className, ...rest }: { as?: "div" | "li"; level: RiskLevel } & ComponentPropsWithRef<"div">) {
  const Tag = as as "div";
  return <Tag className={cx("lvl-box", className)} data-level={level} {...rest} />;
}

// ---- Pill: position side --------------------------------------------------------------------------------------------
export function Pill({ side, children }: { side: "long" | "short"; children: ReactNode }) {
  return <span className={`pill ${side === "long" ? "pill-long" : "pill-short"}`}>{children}</span>;
}

// ---- Tile: a flat inner surface (surface-2) inside a card. With `label` it renders the stat layout of .stats ------
//   (.k label · .v value · .s sub line), otherwise just its children.
type TileTag = "div" | "section" | "p" | "span";
type TileProps = {
  as?: TileTag;
  label?: ReactNode;
  value?: ReactNode;
  /** Extra classes of the value line (colour, flex). */
  valueClassName?: string;
  sub?: ReactNode;
} & ComponentPropsWithRef<"div">;
export function Tile({ as = "div", label, value, valueClassName, sub, className, children, ...rest }: TileProps) {
  const Tag = as as "div";
  return (
    <Tag className={cx("tile", className)} {...rest}>
      {label !== undefined && (
        <>
          <div className="k">{label}</div>
          <div className={cx("v num", valueClassName)}>{value}</div>
          {sub !== undefined && sub !== null && sub !== false && <div className="s">{sub}</div>}
        </>
      )}
      {children}
    </Tag>
  );
}

// ---- Well: the sunken chart area (surface-2 → --deep) ----------------------------------------------------------------
export function Well({ className, ...rest }: ComponentPropsWithRef<"div">) {
  return <div className={cx("well", className)} {...rest} />;
}

// ---- Field: text input / select with the input stroke and focus ring; invalid sets aria-invalid --------------------
export function Field({ invalid, className, ...rest }: { invalid?: boolean } & ComponentPropsWithRef<"input">) {
  return <input className={cx("field", className)} aria-invalid={invalid} {...rest} />;
}
export function Select({ className, ...rest }: ComponentPropsWithRef<"select">) {
  return <select className={cx("field", className)} {...rest} />;
}
/** Multi-line Field (same stroke and focus ring; vertical padding, resizes vertically). */
export function TextArea({ invalid, className, ...rest }: { invalid?: boolean } & ComponentPropsWithRef<"textarea">) {
  return <textarea className={cx("field field-area", className)} aria-invalid={invalid} {...rest} />;
}

// ---- ToggleChip: one of several on/off options (multi-select), aria-pressed; 30 px tall for touch ------------------
export function ToggleChip({ pressed, className, ...rest }: { pressed: boolean } & Omit<ComponentPropsWithRef<"button">, "aria-pressed">) {
  return <button type="button" className={cx("chip chip-toggle", className)} aria-pressed={pressed} {...rest} />;
}

// ---- Segmented: one choice out of a few ------------------------------------------------------------------------------
//   pressed  role=group, toggle buttons (aria-pressed)
//   tabs     role=tablist, tabs (aria-selected)
//   nav      <nav>, links (aria-current="page")
export interface SegOption<T extends string | number> {
  value: T;
  label: ReactNode;
  title?: string;
  /** nav mode: the link target. */
  href?: string;
  /** data-* attributes of the item (test hooks). */
  data?: Record<`data-${string}`, string>;
}
interface SegProps<T extends string | number> {
  mode: "pressed" | "tabs" | "nav";
  label: string;
  value: T;
  options: readonly SegOption<T>[];
  onChange?: (v: T) => void;
  disabled?: boolean;
  /** Class of every item (e.g. "num" for numeric options). */
  itemClassName?: string;
  "data-testid"?: string;
}
export function Segmented<T extends string | number>({ mode, label, value, options, onChange, disabled, itemClassName, ...rest }: SegProps<T>) {
  if (mode === "nav")
    return (
      <nav className="seg" aria-label={label} {...rest}>
        {options.map((o) => (
          <TLink key={o.value} href={o.href!} aria-current={o.value === value ? "page" : undefined} title={o.title} className={itemClassName} {...o.data}>
            {o.label}
          </TLink>
        ))}
      </nav>
    );
  const tabs = mode === "tabs";
  return (
    <div className="seg" role={tabs ? "tablist" : "group"} aria-label={label} {...rest}>
      {options.map((o) => (
        <button
          key={o.value}
          role={tabs ? "tab" : undefined}
          aria-selected={tabs ? o.value === value : undefined}
          aria-pressed={tabs ? undefined : o.value === value}
          disabled={disabled}
          onClick={() => onChange?.(o.value)}
          title={o.title}
          className={itemClassName}
          {...o.data}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
