import { useState } from "react";
import { Link } from "react-router";
import { Modal } from "../../shared/ui/Modal";
import { UiIcon } from "../../shared/ui/UiIcon";
import { useWorkspaceNavigation } from "./WorkspaceNavigation";
export function WorkspaceHelp() {
  const navigation = useWorkspaceNavigation();
  const [open, setOpen] = useState(false);
  const title = navigation.current?.label ?? "tu espacio";
  return (
    <>
      <button
        className="shell-icon-button"
        aria-label="Ayuda de esta página"
        title="Ayuda de esta página"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <UiIcon name="help" />
      </button>
      {open && (
        <Modal
          title={`Ayuda · ${title}`}
          icon="help"
          onClose={() => setOpen(false)}
          closeLabel="Cerrar ayuda de página"
        >
          <p>
            {navigation.current?.detail ??
              "Navega por los destinos disponibles para tu cuenta."}
          </p>
          {navigation.active === "masters" ? (
            <p>
              Los cambios de la hoja permanecen pendientes hasta Guardar
              cambios. Ampliar la hoja, ajustar columnas o elegir una vista no
              publica datos. Importar requiere revisar y confirmar; una
              publicación conserva el historial.
            </p>
          ) : navigation.active === "configuration" ? (
            <p>
              Las opciones se muestran según tu acceso vigente. Consulta el área
              y el rol en Mi cuenta; cambiar una preferencia visual no modifica
              permisos.
            </p>
          ) : (
            <p>
              El menú lateral reúne módulos y subsecciones. En la barra
              colapsada, un módulo abre sus páginas en un panel. ETL y
              Reportería continúan en preparación.
            </p>
          )}
          <p>
            Marca hasta cinco favoritos con la estrella. Ctrl+K permite buscar
            tus páginas. Mi trabajo y las preferencias están dentro del menú de
            tu cuenta.
          </p>
          <ul>
            {navigation.destinations
              .filter((item) =>
                ["/permissions", "/security"].includes(item.path),
              )
              .map((item) => (
                <li key={item.path}>
                  <Link to={item.path} onClick={() => setOpen(false)}>
                    {item.label}
                  </Link>
                </li>
              ))}
          </ul>
          <details className="workspace-quick-guide">
            <summary>Guía rápida opcional</summary>
            <ol>
              <li>
                <strong>Navegación.</strong> Abre un módulo del menú lateral. Si
                la barra está colapsada, sus páginas se abren en un panel;
                Ctrl+K permite buscar destinos autorizados.
              </li>
              <li>
                <strong>Favoritos.</strong> Marca la estrella junto a una página
                para guardarla en el bloque Favoritos. Puedes retirar la marca
                en cualquier momento.
              </li>
              <li>
                <strong>Maestras.</strong> Si cuentas con acceso, abre una
                maestra y su periodo. La hoja conserva los cambios hasta Guardar
                o Descartar; los campos protegidos muestran un candado. Revisa
                incidencias antes de publicar.
              </li>
            </ol>
            <p>
              Inicio permite ordenar u ocultar sus tarjetas y restablecerlas;
              las páginas siguen en el menú. El perfil, la seguridad y la salida
              están en Mi cuenta.
            </p>
          </details>
        </Modal>
      )}
    </>
  );
}
