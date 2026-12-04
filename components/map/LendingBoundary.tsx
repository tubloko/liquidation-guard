"use client";
// Error boundary around every lending element of /map/SOL (tiles, age line, notes, the lending series of the chart).
// The lending file is deep-checked before it gets here (lib/data/lendingSchema.ts parseLendingMap); this is the
// second line: if a lending element still throws while rendering, it is replaced by `fallback` (nothing, or the
// perps-only chart) and `onError` tells the page to drop lending until the next snapshot. The perps map never depends
// on it. A new `resetKey` (the next lending snapshot) clears the error.
import { Component, type ReactNode } from "react";

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  resetKey?: unknown;
  onError?: (error: unknown) => void;
}
interface State {
  failed: boolean;
  key: unknown;
}

export default class LendingBoundary extends Component<Props, State> {
  state: State = { failed: false, key: this.props.resetKey };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey !== state.key ? { failed: false, key: props.resetKey } : null;
  }

  componentDidCatch(error: unknown) {
    this.props.onError?.(error);
  }

  render() {
    return this.state.failed ? (this.props.fallback ?? null) : this.props.children;
  }
}
