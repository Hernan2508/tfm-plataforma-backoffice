export function validatePersonNames(values: Record<string, string>) {
  const first = (values.first_name ?? "").trim();
  const last = (values.last_name ?? "").trim();
  const fields: Record<string, string[]> = {};
  if (!first) fields.first_name = ["Escribe los nombres."];
  if (!last) fields.last_name = ["Escribe los apellidos."];
  if (Object.keys(fields).length)
    return { message: "Completa nombres y apellidos.", fields };
  if ((first + " " + last).length > 150)
    return {
      message: "El nombre completo debe tener hasta 150 caracteres.",
      fields: {
        first_name: ["Acorta el nombre completo."],
        last_name: ["Acorta el nombre completo."],
      },
    };
}
