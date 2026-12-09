// Button primitive (docs/ui-components.md). Fixed variants over the .btn classes in app/globals.css; callers pass
// variant / size / icon and, for layout only (margin, flex, width), a className. Never write "btn …" by hand.
//   variant  primary (accent fill) · secondary (translucent fill, the default) · ghost (no fill until hover)
//   size     xs 28 px (icon rows inside lists) · sm 30 px · md 36 px (default) · lg 46 px
//   icon     square: width = height (xs 28, sm 30, md 36)
// Fab: the one floating action button (Feedback): primary lg, fixed bottom-right above the safe area, elevation 3,
// hidden while a dialog or sheet is open (.fab in app/globals.css).
import Link from "next/link";
import type { ComponentPropsWithRef } from "react";
import { TLink } from "./RouteTransition";

export type ButtonVariant = "primary" | "secondary" | "ghost";
export type ButtonSize = "xs" | "sm" | "md" | "lg";
export interface ButtonStyle {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Square icon-only button (needs an aria-label). */
  icon?: boolean;
  className?: string;
}

/** The class list of a button look. Only for an element that is neither a button nor a link (a static label). */
export function buttonClass({ variant = "secondary", size = "md", icon = false, className }: ButtonStyle = {}): string {
  return [
    "btn",
    variant === "primary" ? "btn-primary" : variant === "ghost" ? "btn-ghost" : "",
    size === "md" ? "" : `btn-${size}`,
    icon ? "btn-icon" : "",
    className ?? "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function Button({ variant, size, icon, className, ...rest }: ButtonStyle & Omit<ComponentPropsWithRef<"button">, "className">) {
  return <button className={buttonClass({ variant, size, icon, className })} {...rest} />;
}

type LinkProps = ButtonStyle &
  Omit<ComponentPropsWithRef<"a">, "className" | "href"> & {
    href: string;
    /** Internal links run inside a view transition (TLink) unless false (plain next/link, e.g. on error pages). */
    transition?: boolean;
  };

/** A link that looks like a button. Internal paths ("/…") use the router; anything else ("#main", https://…) is a plain anchor. */
export function ButtonLink({ variant, size, icon, className, href, transition = true, ...rest }: LinkProps) {
  const cls = buttonClass({ variant, size, icon, className });
  if (!href.startsWith("/")) return <a href={href} className={cls} {...rest} />;
  if (!transition) return <Link href={href} className={cls} {...rest} />;
  return <TLink href={href} className={cls} {...rest} />;
}

/** Floating action button (primary, lg, fixed bottom-right, elevation 3). One per page: Feedback. */
export function Fab({ className, ...rest }: Omit<ComponentPropsWithRef<"button">, "className"> & { className?: string }) {
  return <button type="button" className={buttonClass({ variant: "primary", size: "lg", className: ["fab", className].filter(Boolean).join(" ") })} {...rest} />;
}
