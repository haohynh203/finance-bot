import { Component, type ReactNode } from "react";

const RELOADED_AT = "reloaded-for-new-version";

/**
 * A deploy renames the lazy-loaded files, so an app opened earlier asks for ones that are gone.
 * Reloading picks up the new names; at most once a minute, so a real outage cannot loop.
 */
export function reloadOnStaleFiles() {
  window.addEventListener("vite:preloadError", () => {
    try {
      if (Date.now() - Number(sessionStorage.getItem(RELOADED_AT)) < 60_000) return;
      sessionStorage.setItem(RELOADED_AT, String(Date.now()));
    } catch {
      return; // without storage a loop cannot be ruled out; the button below still works
    }
    location.reload();
  });
}

export class CrashGuard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="mx-auto grid min-h-dvh max-w-sm place-content-center gap-3 p-4 text-center">
        <p>Không hiển thị được trang này. Có thể ứng dụng vừa được cập nhật.</p>
        <button className="rounded-lg border px-4 py-2 font-semibold" type="button" onClick={() => location.reload()}>
          Tải lại
        </button>
      </main>
    );
  }
}
