import { api } from "../../shared/api/accessClient";
import { useEffect, useRef, useState } from "react";
import bundleUrl from "swagger-ui-dist/swagger-ui-bundle.js?url";
import cssUrl from "swagger-ui-dist/swagger-ui.css?url";
import {
  docsRequestInterceptor,
  schemaForViewer,
  type ApiSchema,
  type SwaggerRequest,
  type SwaggerResponse,
} from "./docsTransport";

interface SwaggerOptions {
  domNode: HTMLElement;
  spec: ApiSchema;
  url: string;
  layout: string;
  validatorUrl: null;
  persistAuthorization: boolean;
  queryConfigEnabled: boolean;
  deepLinking: boolean;
  withCredentials: boolean;
  showMutatedRequest: boolean;
  tryItOutEnabled: boolean;
  supportedSubmitMethods: string[];
  defaultModelsExpandDepth: number;
  requestInterceptor: (request: SwaggerRequest) => Promise<SwaggerRequest>;
  responseInterceptor: (response: SwaggerResponse) => Promise<SwaggerResponse>;
}

type SwaggerWindow = Window & {
  SwaggerUIBundle: (options: SwaggerOptions) => {
    specActions: { updateUrl: (url: string) => void };
  };
};

const frameDocument = `<!doctype html>
<html lang="es">
  <head>
    <meta charset="utf-8">
    <meta name="referrer" content="no-referrer">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <link rel="stylesheet" href="${cssUrl}">
    <style>
      body { margin: 0; padding: 12px; background: var(--surface, white); color: var(--text, #172d40); }
      html[data-theme="dark"] .swagger-ui .info .title,
      html[data-theme="dark"] .swagger-ui .info p,
      html[data-theme="dark"] .swagger-ui .info li,
      html[data-theme="dark"] .swagger-ui .opblock .opblock-summary-description,
      html[data-theme="dark"] .swagger-ui .opblock .opblock-summary-path,
      html[data-theme="dark"] .swagger-ui .opblock .opblock-section-header h4,
      html[data-theme="dark"] .swagger-ui .opblock .opblock-section-header label,
      html[data-theme="dark"] .swagger-ui .opblock-tag,
      html[data-theme="dark"] .swagger-ui .opblock-description-wrapper p,
      html[data-theme="dark"] .swagger-ui .opblock-title_normal,
      html[data-theme="dark"] .swagger-ui .parameter__name,
      html[data-theme="dark"] .swagger-ui .parameter__type,
      html[data-theme="dark"] .swagger-ui .parameter__in,
      html[data-theme="dark"] .swagger-ui .servers-title,
      html[data-theme="dark"] .swagger-ui .schemes-title,
      html[data-theme="dark"] .swagger-ui .response-col_status,
      html[data-theme="dark"] .swagger-ui .response-col_description,
      html[data-theme="dark"] .swagger-ui .response-col_links,
      html[data-theme="dark"] .swagger-ui table thead tr th,
      html[data-theme="dark"] .swagger-ui label,
      html[data-theme="dark"] .swagger-ui .tab li,
      html[data-theme="dark"] .swagger-ui .btn { color: var(--text); }
      html[data-theme="dark"] .swagger-ui .opblock .opblock-section-header,
      html[data-theme="dark"] .swagger-ui .scheme-container,
      html[data-theme="dark"] .swagger-ui input,
      html[data-theme="dark"] .swagger-ui select,
      html[data-theme="dark"] .swagger-ui textarea { background: var(--input); color: var(--text); border-color: var(--border-strong); }
      html[data-theme="dark"] .swagger-ui svg { fill: var(--text); }
      html[data-theme="dark"] .swagger-ui a { color: var(--link); }
      .swagger-ui .scheme-container .auth-wrapper,
      .swagger-ui .opblock .authorization__btn { display: none; }
      .swagger-ui .wrapper { padding: 0 8px; }
      .swagger-ui .info hgroup.main a { display: none; }
      :focus-visible { outline: 3px solid #d78312; outline-offset: 3px; }
      @media (max-width: 760px) {
        body { padding: 8px; }
        .swagger-ui .wrapper { padding: 0; }
      }
    </style>
  </head>
  <body>
    <div id="swagger-root"></div>
    <script src="${bundleUrl}"></script>
  </body>
</html>`;

export function SwaggerViewer({
  schema,
  onResponse,
  onError,
}: {
  schema: ApiSchema;
  onResponse: (response: SwaggerResponse) => Promise<void>;
  onError: (message: string) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const observer = useRef<ResizeObserver | undefined>(undefined);
  const themeObserver = useRef<MutationObserver | undefined>(undefined);
  const live = useRef(true);
  const responseRef = useRef(onResponse);
  const [height, setHeight] = useState(480);
  useEffect(() => {
    responseRef.current = onResponse;
  }, [onResponse]);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      observer.current?.disconnect();
      themeObserver.current?.disconnect();
    };
  }, []);

  function mountViewer() {
    const win = frame.current?.contentWindow as SwaggerWindow | null;
    const node = win?.document.getElementById("swagger-root");
    if (!win || !node || !live.current) return;
    const syncTheme = () => {
      const root = win.document.documentElement;
      root.dataset.theme = document.documentElement.dataset.theme;
      root.style.colorScheme = document.documentElement.style.colorScheme;
      const styles = getComputedStyle(document.documentElement);
      for (const token of ["surface", "text", "input", "border-strong", "link"])
        root.style.setProperty(
          `--${token}`,
          styles.getPropertyValue(`--${token}`),
        );
    };
    syncTheme();
    themeObserver.current?.disconnect();
    themeObserver.current = new MutationObserver(syncTheme);
    themeObserver.current.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    if (typeof win.SwaggerUIBundle !== "function") {
      onError(
        "No pudimos cargar el visor local. Vuelve a abrir la documentación.",
      );
      return;
    }
    const generation = api.sessionGeneration();
    const currentSession = () => generation === api.sessionGeneration();
    const origin = window.location.origin;
    const intercept = docsRequestInterceptor(origin);
    const viewer = win.SwaggerUIBundle({
      domNode: node,
      spec: schemaForViewer(schema),
      url: new URL("/api/schema/", origin).href,
      layout: "BaseLayout",
      validatorUrl: null,
      persistAuthorization: false,
      queryConfigEnabled: false,
      deepLinking: false,
      withCredentials: true,
      showMutatedRequest: false,
      tryItOutEnabled: false,
      supportedSubmitMethods: ["get", "post", "patch", "put", "delete"],
      defaultModelsExpandDepth: -1,
      requestInterceptor: async (request) => {
        if (!live.current) throw new Error("El visor se ha cerrado.");
        if (!currentSession())
          throw new Error("La sesión del visor ha cambiado.");
        const prepared = await intercept(request);
        if (!live.current || !currentSession())
          throw new Error("La sesión del visor ha cambiado.");
        return prepared;
      },
      responseInterceptor: async (response) => {
        if (live.current && currentSession())
          await responseRef.current(response);
        return response;
      },
    });
    // Inline specs can clear Swagger's context URL. Relative servers need an
    // explicit document URL because this widget lives in about:srcdoc.
    viewer.specActions.updateUrl(new URL("/api/schema/", origin).href);
    observer.current?.disconnect();
    observer.current = new ResizeObserver(() => {
      if (live.current)
        setHeight((previous) => {
          const next = Math.min(
            12000,
            Math.max(480, Math.ceil(node.getBoundingClientRect().height) + 32),
          );
          return previous === next ? previous : next;
        });
    });
    observer.current.observe(node);
  }

  // Removing this iframe destroys the widget's document, React root and listeners.
  return (
    <iframe
      ref={frame}
      title="Contrato y operaciones de la API"
      className="swagger-frame"
      srcDoc={frameDocument}
      onLoad={mountViewer}
      style={{ height }}
    />
  );
}
