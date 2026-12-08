// M7 route morph boundary. With `experimental.viewTransition` Next's React exposes <ViewTransition>: a navigation
// (link, router.push, back / forward) that changes what is inside it runs as a view transition, so the page
// cross-fades (class "route" -> app/globals.css) and elements that keep a view-transition-name across pages morph
// (the map card, c-map). Where the component does not exist (React stable in unit tests) or the browser has no
// View Transitions API, children render as they are and navigation is the plain instant swap.
import * as React from "react";
import type { ComponentType, ReactNode } from "react";

type VTProps = { children: ReactNode; default?: string; enter?: string; exit?: string; update?: string };
const Impl = ((React as unknown as Record<string, unknown>).ViewTransition ?? (React as unknown as Record<string, unknown>).unstable_ViewTransition) as ComponentType<VTProps> | undefined;

export const hasRouteTransitions = !!Impl;

export default function RouteTransition({ children }: { children: ReactNode }) {
  return Impl ? <Impl default="route">{children}</Impl> : <>{children}</>;
}
