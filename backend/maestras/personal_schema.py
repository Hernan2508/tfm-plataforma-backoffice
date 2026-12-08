"""Explicit initial Personal schema; no personnel data or inferred business identity."""

HEADERS = (
    "Fecha",
    "AREA",
    "ESTADO",
    "APELLIDOSYNOMBRES",
    "DNI",
    "CARGO",
    "MANDODIRECTO",
    "USUARIOPSI",
    "ZONAL",
    "ZONAL2",
    "FUNCION",
    "ACTIVIDAD_A",
    "ACTIVIDAD_B",
    "ACTIVIDAD_C",
    "ACTIVIDAD_D",
    "EXCLUSIONES_RICA",
    "CORREO_TRABAJO",
    "CARGO_AGRUPADO_RICA",
    "SEXO",
    "FECHA_NACIMIENTO",
    "USUARIO_AGENDADOR",
    "USUARIO_+SIMPLE",
    "PERFIL_GESTOR",
    "EQUIPO_DE_TRABAJO",
    "HABILIDADES",
    "AREA_PROCESOS",
    "CATEGORIA",
    "GRUPO_RETORNO_OFICINA",
    "FECHA_JUBILACION",
    "FECHA_PASE_COM",
    "COMPLEJIDAD_1ra_ACTIVIDAD",
    "COMPLEJIDAD_2da_ACTIVIDAD",
    "COMPLEJIDAD_3ra_ACTIVIDAD",
    "COMPLEJIDAD_4ta_ACTIVIDAD",
    "MOTIVOS_EXCLUSIONES_RICA",
    "SUBMOTIVOS_EXCLUSIONES_RICA",
    "NUEVO_CARGO_RICA",
    "AGRUP_FUNC",
    "CIP",
)


def is_personal(fields):
    return any(
        field["source_name"] == "Fecha" and field.get("is_period") is True for field in fields
    )


def is_period(field):
    return field["source_name"] == "Periodo" or (
        field["source_name"] == "Fecha" and field.get("is_period") is True
    )
