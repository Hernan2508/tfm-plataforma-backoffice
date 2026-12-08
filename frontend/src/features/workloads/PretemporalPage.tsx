import { useEffect, useState } from "react";
import { Modal } from "../../shared/ui/Modal";
import { UiIcon } from "../../shared/ui/UiIcon";
import { Notice, PageHeading } from "../../shared/ui/feedback";
import {
  failureMessage,
  loads,
  rows,
  type Category,
  type Load,
  type LoadPage,
  type RowPage,
} from "./client";
import { PretemporalUpload } from "./PretemporalUpload";
import { WorkloadNavigation } from "./WorkloadNavigation";
import { workloadDate } from "./workloadFormatting";
import "./pretemporal.css";

const labels: Record<Category, string> = {
  recepcionados: "Recepcionados",
  pendientes: "Pendientes",
  otros: "Otros estados",
};
export default function PretemporalPage() {
  const [uploadOpen, setUploadOpen] = useState(false);
  const [selected, setSelected] = useState<Load>();
  const [list, setList] = useState<LoadPage>();
  const [loadPage, setLoadPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const [category, setCategory] = useState<Category>("recepcionados");
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [ticket, setTicket] = useState("");
  const [data, setData] = useState<{ key: string; value: RowPage }>();
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [message, setMessage] = useState("");
  const [detail, setDetail] = useState<RowPage["results"][number]>();
  const key = `${selected?.id}/${category}/${page}/${ticket}/${revision}`;
  const current = data?.key === key ? data.value : undefined;
  useEffect(() => {
    const abort = new AbortController();
    void loads(loadPage, abort.signal)
      .then((value) => {
        setList(value);
        setListError("");
      })
      .catch((failure) => {
        if (!abort.signal.aborted) setListError(failureMessage(failure));
      });
    return () => abort.abort();
  }, [loadPage, revision]);
  useEffect(() => {
    if (!selected) return;
    const abort = new AbortController();
    void rows(selected.id, category, ticket, page, abort.signal)
      .then((value) => {
        setData({ key, value });
        setError("");
      })
      .catch((failure) => {
        if (!abort.signal.aborted) setError(failureMessage(failure));
      });
    return () => abort.abort();
  }, [selected, category, ticket, page, key]);
  function open(load: Load) {
    setSelected(load);
    setCategory("recepcionados");
    setPage(1);
    setTicket("");
    setSearch("");
    setError("");
    setDetail(undefined);
  }
  const columns =
    selected?.headers
      .map((name, index) => ({ name, index }))
      .filter(({ name }) =>
        [
          "ticket",
          "estado",
          "fecharegistro",
          "quiebre",
          "motivo",
          "submotivo",
        ].includes(name.toLowerCase()),
      ) ?? [];
  return (
    <div className="pretemporal-page">
      <WorkloadNavigation />
      <PageHeading
        title="Pretemporal"
        detail="Consolida los archivos de PSI y consulta tus registros recepcionados y pendientes."
      />
      <section className="pretemporal-toolbar">
        <div>
          <h2>
            <UiIcon name="layers" />
            Tus cargas de PSI
          </h2>
          <p>El ZIP original y la ubicación de cada registro se conservan.</p>
        </div>
        <button onClick={() => setUploadOpen(true)}>
          <UiIcon name="upload" />
          Subir ZIP
        </button>
      </section>
      <Notice message={message} />
      <Notice error message={listError} />
      <section className="pretemporal-history" aria-label="Historial de cargas">
        {!list && !listError && <p role="status">Consultando cargas…</p>}
        {list?.count === 0 && (
          <div className="pretemporal-empty">
            <UiIcon name="file" />
            <h3>Empieza con un archivo de PSI</h3>
            <p>
              Sube tu primer ZIP para ver aquí el resumen y consultar sus
              registros.
            </p>
          </div>
        )}
        {list?.results.map((load) => (
          <button
            className={`secondary pretemporal-load ${selected?.id === load.id ? "selected" : ""}`}
            key={load.id}
            onClick={() => open(load)}
            aria-pressed={selected?.id === load.id}
          >
            <UiIcon name="file" />
            <span>
              <strong>{load.filename}</strong>
              <small>
                {workloadDate(load.created_at, true)} · {load.files} CSV
              </small>
            </span>
            <b>
              {Object.values(load.counts)
                .reduce((a, b) => a + b, 0)
                .toLocaleString("es-PE")}{" "}
              registros
            </b>
            <UiIcon name="arrow" />
          </button>
        ))}
        {list && list.count > 20 && (
          <div className="pretemporal-pager">
            <button
              className="secondary"
              disabled={loadPage === 1}
              onClick={() => setLoadPage(loadPage - 1)}
            >
              Anterior
            </button>
            <span>Cargas · página {loadPage}</span>
            <button
              className="secondary"
              disabled={loadPage * 20 >= list.count}
              onClick={() => setLoadPage(loadPage + 1)}
            >
              Siguiente
            </button>
          </div>
        )}
      </section>
      {selected && (
        <section
          className="pretemporal-results"
          aria-label="Registros de la carga"
        >
          <header>
            <h2>Registros de la carga</h2>
            <p>{selected.filename}</p>
          </header>
          {!!selected.omitted_records && (
            <Notice
              message={`Se omitieron ${selected.omitted_records.toLocaleString("es-PE")} registros con requerimiento vacío. Los totales muestran solo los registros incorporados.`}
            />
          )}
          <div
            className="pretemporal-categories"
            role="group"
            aria-label="Estado del registro"
          >
            {(Object.keys(labels) as Category[])
              .filter((state) => state !== "otros" || selected.counts.otros > 0)
              .map((state) => (
                <button
                  className="secondary"
                  data-category={state}
                  key={state}
                  aria-pressed={category === state}
                  onClick={() => {
                    setCategory(state);
                    setPage(1);
                    setError("");
                  }}
                >
                  <UiIcon
                    name={
                      state === "recepcionados"
                        ? "check"
                        : state === "pendientes"
                          ? "clock"
                          : "file"
                    }
                  />
                  <span>
                    {labels[state]}
                    <strong>
                      {selected.counts[state].toLocaleString("es-PE")}
                    </strong>
                  </span>
                </button>
              ))}
          </div>
          <form
            className="pretemporal-search"
            onSubmit={(event) => {
              event.preventDefault();
              setTicket(search.trim());
              setPage(1);
              setError("");
            }}
          >
            <label>
              Buscar por Ticket
              <input
                value={search}
                maxLength={255}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Escribe el identificador"
              />
            </label>
            <button className="secondary" type="submit">
              <UiIcon name="search" />
              Buscar
            </button>
          </form>
          <Notice error message={error} />
          {error && (
            <button
              className="secondary"
              onClick={() => {
                setError("");
                setRevision(revision + 1);
              }}
            >
              <UiIcon name="undo" />
              Volver a consultar
            </button>
          )}
          {!current && !error && <p role="status">Consultando registros…</p>}
          {current && (
            <>
              <div
                className="pretemporal-table"
                role="region"
                aria-label="Tabla de registros"
                tabIndex={0}
              >
                <table>
                  <thead>
                    <tr>
                      {columns.map((column) => (
                        <th key={column.index} scope="col">
                          {column.name}
                        </th>
                      ))}
                      <th scope="col">Detalle</th>
                    </tr>
                  </thead>
                  <tbody>
                    {current.results.map((row) => (
                      <tr key={row.position}>
                        {columns.map((column) => (
                          <td key={column.index}>
                            {row.values[column.index] || "—"}
                          </td>
                        ))}
                        <td>
                          <button
                            className="secondary"
                            aria-label={`Ver registro ${row.position}`}
                            onClick={() => setDetail(row)}
                          >
                            <UiIcon name="eye" />
                            Ver
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {current.count === 0 && (
                <p className="pretemporal-empty">
                  No hay registros para esta selección.
                </p>
              )}
              <div className="pretemporal-pager">
                <button
                  className="secondary"
                  disabled={page === 1}
                  onClick={() => setPage(page - 1)}
                >
                  Anterior
                </button>
                <span>
                  Página {page} · {current.count.toLocaleString("es-PE")}{" "}
                  registros
                </span>
                <button
                  className="secondary"
                  disabled={page * 50 >= current.count}
                  onClick={() => setPage(page + 1)}
                >
                  Siguiente
                </button>
              </div>
            </>
          )}
        </section>
      )}
      {uploadOpen && (
        <PretemporalUpload
          onClose={() => setUploadOpen(false)}
          onLoaded={(load, reused) => {
            setUploadOpen(false);
            open(load);
            setLoadPage(1);
            setRevision(revision + 1);
            setMessage(
              reused
                ? "Este ZIP ya estaba registrado. Abrimos la carga existente."
                : "Carga completada. Ya puedes consultar los registros.",
            );
          }}
        />
      )}
      {detail && selected && (
        <Modal
          title={`Detalle del registro ${detail.position}`}
          icon="file"
          className="pretemporal-modal pretemporal-record-modal"
          onClose={() => setDetail(undefined)}
          footer={
            <button className="secondary" onClick={() => setDetail(undefined)}>
              <UiIcon name="close" />
              Cerrar
            </button>
          }
        >
          <div className="pretemporal-record-origin">
            <span className="workload-group-icon">
              <UiIcon name="file" />
            </span>
            <div>
              <span>Archivo de origen</span>
              <strong>{detail.source_file}</strong>
            </div>
            <span className="workload-count">Fila {detail.source_row}</span>
          </div>
          <dl className="pretemporal-detail">
            {selected.headers.map((name, index) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{detail.values[index] || "—"}</dd>
              </div>
            ))}
          </dl>
        </Modal>
      )}
    </div>
  );
}
