import React from 'react';

interface State {
  error: Error | null;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error('stuttometer-web render error', error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#111317] p-6 text-[#F1F5F9]">
        <div className="max-w-md rounded-lg border border-[#283042] bg-[#161A22] p-6" role="alert">
          <h1 className="text-base font-semibold">Something went wrong</h1>
          <p className="mt-2 text-sm text-[#94A3B8]">
            The dashboard hit a rendering error, possibly from imported data. Your settings are kept
            in local storage; reloading starts with an empty session.
          </p>
          <p className="mt-3 break-words font-mono text-xs text-[#FCA5A5]">
            {this.state.error.message}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 rounded bg-[#10B981] px-4 py-2 text-sm font-semibold text-[#062217]"
          >
            Reload dashboard
          </button>
        </div>
      </div>
    );
  }
}
