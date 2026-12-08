import { Component, Suspense, useEffect, type ReactNode } from "react";
import { useLocation } from "react-router";
function RouteLoading() {
  useEffect(
    () => () => {
      window.requestAnimationFrame(() => {
        if (document.querySelector("dialog[open]")) return;
        const heading = document.querySelector<HTMLElement>("#content h1");
        if (heading) {
          heading.tabIndex = -1;
          heading.focus({ preventScroll: true });
        }
      });
    },
    [],
  );
  return <p role="status">Cargando la página…</p>;
}
class RouteFailure extends Component<
  { path: string; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidUpdate(previous: { path: string }) {
    if (previous.path !== this.props.path && this.state.failed)
      this.setState({ failed: false });
  }
  render() {
    return this.state.failed ? (
      <div role="alert">
        <p>
          No se pudo cargar esta página. Comprueba la conexión antes de volver a
          cargarla.
        </p>
        <button className="secondary" onClick={() => window.location.reload()}>
          Volver a cargar la página
        </button>
      </div>
    ) : (
      this.props.children
    );
  }
}
export function RouteLoadingBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <RouteFailure path={pathname}>
      <Suspense fallback={<RouteLoading />}>{children}</Suspense>
    </RouteFailure>
  );
}
