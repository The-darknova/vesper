import { AlertTriangle, RefreshCw } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error.message || "Unexpected rendering error.",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error("Vesper UI ErrorBoundary caught error:", error, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen obsidian-canvas text-zinc-100 flex items-center justify-center p-6">
          <div className="max-w-lg w-full rounded-3xl bento-card p-6 space-y-4 shadow-2xl">
            <div className="flex items-center gap-3 text-rose-300">
              <div className="h-10 w-10 rounded-xl border border-rose-400/30 bg-rose-400/10 flex items-center justify-center">
                <AlertTriangle className="h-5 w-5 shrink-0" />
              </div>
              <h1 className="text-lg font-bold text-white">Control Room Rendering Error</h1>
            </div>
            <p className="text-sm text-zinc-300">
              An unexpected error interrupted the dashboard view. No backend state was lost.
            </p>
            <pre className="rounded-2xl border border-white/[0.08] bg-[#0B0C10] p-3 text-xs font-mono text-rose-200 overflow-x-auto whitespace-pre-wrap">
              {this.state.message}
            </pre>
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => this.setState({ hasError: false, message: "" })}
                className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-[#171920] px-4 py-2.5 text-xs font-semibold text-zinc-100 hover:bg-[#20232D] transition-colors"
              >
                Try Again
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-2 rounded-full bg-white px-5 py-2.5 text-xs font-semibold text-[#090A0D] hover:bg-zinc-200 transition-colors"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Reload Control Room
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
