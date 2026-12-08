import "./forms.css";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { ApiError, errorOf } from "../api/accessClient";
import { Notice } from "./feedback";
import { UiIcon, type IconName } from "./UiIcon";
export type FormFeedback = {
  tone: "success" | "error" | "warning";
  message: string;
};

const FormErrors = createContext<Record<string, string[]>>({});

export function Field({
  name,
  label,
  type = "text",
  value,
  defaultValue,
  onChange,
  required = true,
  minLength,
  maxLength,
  autoComplete,
  hint,
  placeholder,
  visibilityLabel,
  icon,
}: {
  name: string;
  label: string;
  type?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (s: string) => void;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  autoComplete?: string;
  hint?: string;
  placeholder?: string;
  visibilityLabel?: string;
  icon?: IconName;
}) {
  const id = useId();
  const [showPassword, setShowPassword] = useState(false);
  const errors = useContext(FormErrors)[name] ?? [];
  const describedBy =
    [hint ? `${id}-hint` : "", errors.length ? `${id}-error` : ""]
      .filter(Boolean)
      .join(" ") || undefined;

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className={`input-wrapper${icon ? " has-field-icon" : ""}`}>
        {icon && (
          <span className="field-icon">
            <UiIcon name={icon} />
          </span>
        )}
        <input
          id={id}
          name={name}
          type={type === "password" && showPassword ? "text" : type}
          value={value}
          defaultValue={defaultValue}
          onChange={onChange ? (e) => onChange(e.target.value) : undefined}
          required={required}
          minLength={minLength}
          maxLength={maxLength}
          autoComplete={autoComplete}
          placeholder={placeholder}
          aria-invalid={errors.length ? true : undefined}
          aria-describedby={describedBy}
        />
        {type === "password" && (
          <button
            className="password-toggle"
            type="button"
            aria-label={`${showPassword ? "Ocultar" : "Mostrar"} ${visibilityLabel ?? label.toLowerCase()}`}
            aria-pressed={showPassword}
            aria-controls={id}
            onClick={() => setShowPassword((v) => !v)}
          >
            {showPassword ? "Ocultar" : "Mostrar"}
          </button>
        )}
      </div>
      {hint && <small id={`${id}-hint`}>{hint}</small>}
      {errors.length > 0 && (
        <p id={`${id}-error`} className="field-error">
          {errors.join(" ")}
        </p>
      )}
    </div>
  );
}

export function Select({
  name,
  label,
  children,
  value,
  onChange,
  required = true,
}: {
  name: string;
  label: string;
  children: ReactNode;
  value?: string;
  onChange?: (s: string) => void;
  required?: boolean;
}) {
  const id = useId();
  const errors = useContext(FormErrors)[name] ?? [];

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        name={name}
        required={required}
        value={value}
        onChange={onChange ? (e) => onChange(e.target.value) : undefined}
        aria-invalid={errors.length ? true : undefined}
        aria-describedby={errors.length ? `${id}-error` : undefined}
      >
        {children}
      </select>
      {errors.length > 0 && (
        <p id={`${id}-error`} className="field-error">
          {errors.join(" ")}
        </p>
      )}
    </div>
  );
}

export function Form({
  children,
  submit,
  text = "Guardar",
  success,
  onSuccess,
  onError,
  reset = true,
  className,
  validation = "browser",
  validate,
  fieldLabels = {},
  onFeedback,
  disabled = false,
  submitIcon,
  id,
  submitButton = true,
}: {
  children: ReactNode;
  submit: (v: Record<string, string>) => Promise<unknown>;
  text?: string;
  success?: string | false;
  onFeedback?: (feedback: FormFeedback) => void;
  disabled?: boolean;
  submitIcon?: IconName;
  id?: string;
  submitButton?: boolean;
  onSuccess?: () => void | Promise<void>;
  onError?: () => void;
  reset?: boolean;
  className?: string;
  validation?: "browser" | "access";
  validate?: (
    values: Record<string, string>,
  ) => { message: string; fields: Record<string, string[]> } | undefined;
  fieldLabels?: Record<string, string>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [fields, setFields] = useState<Record<string, string[]>>({});
  const [unboundFields, setUnboundFields] = useState<Record<string, string[]>>(
    {},
  );
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (validation === "access" && error) {
      notice.current?.focus();
      notice.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [error, validation]);

  async function handle(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || disabled) return;
    const form = e.currentTarget;
    const v = values(form);
    const report = (tone: FormFeedback["tone"], message: string) => {
      if (onFeedback) onFeedback({ tone, message });
      else if (tone === "success") setMessage(message);
      else setError(message);
    };
    setError("");
    setMessage("");
    setFields({});
    setUnboundFields({});
    if (validation === "access") {
      const invalid: Record<string, string[]> = {};
      for (const control of Array.from(form.elements)) {
        if (
          !(control instanceof HTMLInputElement) ||
          !control.name ||
          control.disabled
        )
          continue;
        if (control.validity.valueMissing)
          invalid[control.name] = ["Completa este campo."];
        else if (control.validity.typeMismatch)
          invalid[control.name] = ["Introduce un correo válido."];
        else if (!control.validity.valid)
          invalid[control.name] = ["Revisa el valor de este campo."];
      }
      if (Object.keys(invalid).length) {
        setFields(invalid);
        report("error", "Revisa los campos indicados.");
        notice.current?.focus();
        return;
      }
    }
    const invalid = validate?.(v);
    if (invalid) {
      report("error", invalid.message);
      setFields(invalid.fields);
      notice.current?.focus();
      return;
    }
    setBusy(true);
    try {
      await submit(v);
      if (reset) form.reset();
      if (success !== false) report("success", success ?? "Cambios guardados.");
      try {
        await onSuccess?.();
      } catch {
        report(
          "warning",
          "Los cambios se guardaron, pero no pudimos actualizar la información. Recarga la vista; no repitas la operación.",
        );
      }
    } catch (err) {
      report("error", errorOf(err));
      if (err instanceof ApiError) {
        setFields(err.fields);
        setUnboundFields(
          Object.fromEntries(
            Object.entries(err.fields).filter(
              ([key]) => !form.elements.namedItem(key),
            ),
          ),
        );
      }
      onError?.();
    } finally {
      setBusy(false);
      notice.current?.focus();
    }
  }

  return (
    <FormErrors.Provider value={fields}>
      <form
        id={id}
        className={className}
        onSubmit={handle}
        noValidate={validation === "access"}
        aria-busy={busy}
        onInput={(e) => {
          const input = e.target;
          if (input instanceof HTMLInputElement && fields[input.name])
            setFields((previous) =>
              Object.fromEntries(
                Object.entries(previous).filter(([key]) => key !== input.name),
              ),
            );
        }}
      >
        <fieldset disabled={busy || disabled}>
          {children}
          {submitButton && (
            <button
              type="submit"
              className={submitIcon ? "form-submit-with-icon" : undefined}
            >
              {submitIcon && <UiIcon name={submitIcon} />}
              {busy ? "Procesando…" : text}
              {validation === "access" && <UiIcon name="arrow" />}
            </button>
          )}
        </fieldset>
        <div ref={notice} tabIndex={-1}>
          <Notice message={error} error />
          <Notice message={message} />
          {Object.entries(unboundFields).map(([field, messages]) => (
            <p className="field-error" key={field}>
              {fieldLabels[field] ?? "Campo"}: {messages.join(" ")}
            </p>
          ))}
        </div>
      </form>
    </FormErrors.Provider>
  );
}

function values(form: HTMLFormElement) {
  return Object.fromEntries(new FormData(form)) as Record<string, string>;
}
