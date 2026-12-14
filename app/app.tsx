import { lazy, Suspense, useEffect } from "react";
import { Navigate, Route, Routes } from "react-router";
import { ThemeProvider } from "./theme";
import { ErrorBoundary } from "./error-boundary";
import { useWorkspaceSession } from "./workspace/use-workspace-session";

const loadWorkspace = () => import("./workspace");
const Workspace = lazy(() => loadWorkspace().then((m) => ({ default: m.Workspace })));

const LoginPage = lazy(() => import("./auth").then((m) => ({ default: m.LoginPage })));
const SetupPage = lazy(() => import("./auth").then((m) => ({ default: m.SetupPage })));

function RouteLoadingFallback() {
  return (
    <main className="app-loading" role="status" aria-live="polite">
      <span className="loading-ring" aria-hidden="true" />
      <span>正在进入你的空间……</span>
    </main>
  );
}

function WorkspaceRoute() {
  const { ready, user, handleUnauthorized, connectionError, retry } = useWorkspaceSession();

  useEffect(() => {
    // Fetch the route in parallel with authentication, including cold starts on deep links.
    void loadWorkspace().catch((error: unknown) => console.warn("预加载工作区失败", error));
    if (!new URLSearchParams(window.location.search).has("note")) return;
    // Start the editor download while the session and linked note load.
    void import("./editor").catch((error: unknown) => console.warn("预加载编辑器失败", error));
  }, []);
  if (connectionError)
    return (
      <main className="app-loading" role="alert">
        <span>{connectionError}</span>
        <button className="secondary-button" type="button" onClick={retry}>
          重试
        </button>
      </main>
    );
  if (!ready || !user) return <RouteLoadingFallback />;
  return <Workspace ready={ready} user={user} handleUnauthorized={handleUnauthorized} />;
}

export function App() {
  return (
    <ThemeProvider>
      <ErrorBoundary>
        <div className="app-root">
          <Suspense fallback={<RouteLoadingFallback />}>
            <Routes>
              <Route path="/" element={<Navigate to="/app" replace />} />
              <Route path="/setup" element={<SetupPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/app" element={<WorkspaceRoute />} />
              <Route path="*" element={<Navigate to="/app" replace />} />
            </Routes>
          </Suspense>
        </div>
      </ErrorBoundary>
    </ThemeProvider>
  );
}
