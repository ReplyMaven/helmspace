import { Component, type ReactNode } from 'react';

/** Keeps one broken piece (a comment, a file preview) from taking the whole page down. */
export class ErrorBoundary extends Component<{ children: ReactNode; fallback?: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    console.error(error);
  }
  render() {
    if (this.state.failed) return this.props.fallback ?? <p className="muted flush">This part could not be shown.</p>;
    return this.props.children;
  }
}
