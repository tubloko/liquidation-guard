"use client";
// Route-transition plumbing on stable React (lib/ui/routeTransition.ts):
//   <RouteTransition> sits in the layout and reports "the new route has committed" when the path changes;
//   <TLink> is next/link whose plain left click navigates inside a view transition;
//   useTransitionRouter().push does the same for programmatic navigation (address form, role cards).
// Everything degrades to the ordinary Next navigation: reduced motion, no API, modified clicks, history navigation.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, type ComponentProps, type MouseEvent } from "react";
import { navigateWithTransition, noteHistoryNavigation, routeCommitted, shouldScrollTop } from "@/lib/ui/routeTransition";

const useLayout = typeof window === "undefined" ? useEffect : useLayoutEffect;

export default function RouteTransition() {
  const path = usePathname();
  useEffect(() => {
    window.addEventListener("popstate", noteHistoryNavigation);
    return () => window.removeEventListener("popstate", noteHistoryNavigation);
  }, []);
  const first = useRef(true);
  // A layout effect runs after the commit and before paint: the new page is in the DOM, and it is put at the top
  // before the transition takes its second snapshot (or, without a transition, before the user sees it).
  useLayout(() => {
    if (first.current) {
      first.current = false; // the initial load keeps the browser's own position (reload, #hash)
      return;
    }
    if (shouldScrollTop(window.location.hash)) window.scrollTo({ top: 0, left: 0, behavior: "instant" });
    routeCommitted();
  }, [path]);
  return null;
}

const pathOf = (href: string) => {
  try {
    return new URL(href, window.location.href).pathname;
  } catch {
    return href;
  }
};

export function useTransitionRouter(): { push: (href: string) => void } {
  // The App Router's own context (what next/navigation's useRouter reads), read without its "must be mounted"
  // throw: outside a router (unit tests rendering a card on its own) the link falls back to a plain page load.
  const router = useContext(AppRouterContext);
  return {
    push: useCallback(
      (href: string) => {
        if (!router) return void window.location.assign(href);
        navigateWithTransition(() => router.push(href), pathOf(href) === window.location.pathname);
      },
      [router],
    ),
  };
}

/** A plain primary click without modifiers on a same-origin link in this tab. */
export const isPlainClick = (e: Pick<MouseEvent, "button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey" | "defaultPrevented">, target?: string | null) =>
  e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.defaultPrevented && (!target || target === "_self");

export function TLink({ href, onClick, ...rest }: Omit<ComponentProps<typeof Link>, "href"> & { href: string }) {
  const { push } = useTransitionRouter();
  return (
    <Link
      href={href}
      {...rest}
      onClick={(e) => {
        onClick?.(e);
        if (!isPlainClick(e, rest.target) || href.startsWith("#")) return;
        e.preventDefault();
        push(href);
      }}
    />
  );
}
