import { Modal } from "../../shared/ui/Modal";
import { UiIcon } from "../../shared/ui/UiIcon";
import { useRef, useEffect } from "react";
import type { GridField } from "./gridTypes";
export function MasterFieldDictionary({
  fields,
  selectedId,
  onClose,
}: {
  fields: GridField[];
  selectedId?: string;
  onClose: () => void;
}) {
  const selected = useRef<HTMLElement>(null);
  useEffect(() => {
    selected.current?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId]);
  return (
    <Modal
      title="Diccionario de columnas"
      icon="file"
      className="master-work-modal master-dictionary-modal"
      closeLabel="Cerrar diccionario"
      onClose={onClose}
      footer={
        <button className="secondary" onClick={onClose}>
          <UiIcon name="close" />
          Cerrar
        </button>
      }
    >
      <p className="muted">
        Definición del esquema de este documento. Los valores se conservan como
        texto; las ayudas registradas no crean reglas nuevas de validación.
      </p>
      <div className="master-dictionary-fields">
        {fields.map((field) => (
          <section
            key={field.id}
            ref={field.id === selectedId ? selected : undefined}
            className="master-dictionary-field"
          >
            <h3>
              {field.label}
              {field.is_key ? " · Clave" : ""}
              {field.retired ? " · Retirada" : ""}
            </h3>
            <dl>
              <div>
                <dt>Nombre de origen</dt>
                <dd>{field.source_name}</dd>
              </div>
              <div>
                <dt>Tipo de almacenamiento</dt>
                <dd>Texto</dd>
              </div>
              <div>
                <dt>Descripción</dt>
                <dd>{field.description ?? "Sin descripción registrada"}</dd>
              </div>
              <div>
                <dt>Formato orientativo</dt>
                <dd>{field.format_hint ?? "Sin formato registrado"}</dd>
              </div>
              <div>
                <dt>Ejemplo registrado</dt>
                <dd>{field.example ?? "Sin ejemplo registrado"}</dd>
              </div>
            </dl>
          </section>
        ))}
      </div>
    </Modal>
  );
}
