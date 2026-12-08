export const importGuidance = {
  duplicate_key:
    "Revisa las columnas clave de las filas indicadas. Corrige la clave según el origen; no elimines una fila sin comprobar si representa otro registro.",
  duplicate_dni:
    "Varios registros tienen el mismo DNI. Comprueba si pertenecen a la misma persona en el archivo de origen. El registro de la fuente conserva todas las filas.",
  duplicate_row:
    "Hay filas con los mismos valores. Comprueba el origen antes de hacer correcciones. El registro de la fuente conserva todas las filas.",
  period_mismatch:
    "Comprueba que el archivo corresponde al periodo del borrador. Si pertenece a otro mes, impórtalo en el borrador de ese periodo.",
  blank_value:
    "Comprueba el dato en el origen y complétalo si corresponde. No inventes un valor para ocultar el aviso.",
  required_key_blank:
    "Completa las columnas clave indicadas en cada fila y vuelve a validar.",
  required_field_blank:
    "Completa las columnas obligatorias indicadas en cada fila y vuelve a validar. Las columnas opcionales pueden quedar vacías.",
};

export const dailyDateGuidance =
  "Usa una fecha válida en formato AAAAMMDD en la columna Fecha y comprueba que todas las filas coincidan con el día seleccionado.";
