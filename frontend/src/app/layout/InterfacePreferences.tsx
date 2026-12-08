import { useWorkspaceNavigation } from "./WorkspaceNavigation";
import { UiIcon } from "../../shared/ui/UiIcon";
import { personalTimeZones } from "../../shared/personalTime";
export function InterfacePreferences() {
  const { options, change, message } = useWorkspaceNavigation();
  return (
    <details className="interface-preferences">
      <summary>
        <UiIcon name="settings" />
        Preferencias de interfaz
      </summary>
      <p>
        Se guardan en este navegador para tu cuenta. Solo opciones de interfaz y
        destinos de navegación; sin registros ni credenciales.
      </p>
      <label>
        Densidad de navegación y tarjetas
        <select
          value={options.density}
          onChange={(event) =>
            change({
              density:
                event.target.value === "compact" ? "compact" : "comfortable",
            })
          }
        >
          <option value="comfortable">Cómoda</option>
          <option value="compact">Compacta</option>
        </select>
      </label>
      <label>
        Texto de navegación y cabeceras
        <select
          value={options.text}
          onChange={(event) =>
            change({
              text: event.target.value === "large" ? "large" : "normal",
            })
          }
        >
          <option value="normal">Normal</option>
          <option value="large">Grande</option>
        </select>
      </label>
      <label>
        Movimiento
        <select
          value={options.motion}
          onChange={(event) =>
            change({
              motion: event.target.value === "reduced" ? "reduced" : "system",
            })
          }
        >
          <option value="system">Según el sistema</option>
          <option value="reduced">Reducido</option>
        </select>
      </label>
      <p>
        La hoja de Maestras conserva su propia densidad y ancho de columnas.
      </p>
      <label>
        Zona horaria de fechas personales
        <select
          value={options.personalTimeZone}
          onChange={(event) => change({ personalTimeZone: event.target.value })}
        >
          {personalTimeZones.map((zone) => (
            <option key={zone.id} value={zone.id}>
              {zone.label}
            </option>
          ))}
        </select>
      </label>
      <p>
        Solo se aplica a Mi perfil y Seguridad. Los periodos y registros
        operativos de Actividad y Maestras siguen en America/Lima. Idioma
        actual: español.
      </p>
      <button
        className="secondary"
        disabled={!options.recent.length}
        onClick={() => change({ recent: [] })}
      >
        <UiIcon name="trash" />
        Limpiar accesos recientes
      </button>
      <p role="status">{message}</p>
    </details>
  );
}
