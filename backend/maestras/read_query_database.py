"""Parameterized PostgreSQL text selection, lexical order and grouped facets."""

from django.db.models import Case, Count, F, Func, Q, TextField, Value, When
from django.db.models.fields.json import KeyTextTransform
from django.db.models.functions import Cast, Collate, Concat

from .read_query_rules import selector_prefix
from .row_filters import filter_queryset


class SelectorSHA256(Func):
    template = "encode(sha256(convert_to(%(expressions)s, 'UTF8')), 'hex')"
    output_field = TextField()


def database_filter(records, spec, master_id, *, exclude=None):
    if spec["q"]:
        records = records.alias(read_query_search=Cast("values", TextField())).filter(
            read_query_search__icontains=spec["q"]
        )
    if spec.get("issue", "all") != "all":
        records = records.filter(diagnostics__contains=[{"severity": spec["issue"]}])
    records = filter_queryset(
        records, {key: value for key, value in spec["legacy"].items() if key != exclude}
    )
    for index, (field, rule) in enumerate(spec["columns"].items()):
        if field == exclude:
            continue
        alias, selector = f"read_v2_text_{index}", f"read_v2_key_{index}"
        records = records.alias(**{alias: KeyTextTransform(field, "values")})
        tagged = Case(
            When(**{alias + "__isnull": True}, then=Value("null")),
            default=Concat(Value("text|"), F(alias)),
            output_field=TextField(),
        )
        records = records.alias(
            **{selector: SelectorSHA256(Concat(Value(selector_prefix(master_id, field)), tagged))}
        )
        if rule["mode"] == "values":
            clause = Q(**{selector + "__in": rule["keys"]})
        elif rule["mode"] == "all":
            clause = ~Q(**{selector + "__in": rule["exclude_keys"]})
        else:
            clause = (
                Q(**{alias + "__contains": rule["search"]})
                | Q(**{selector + "__in": rule["include_keys"]})
            ) & ~Q(**{selector + "__in": rule["exclude_keys"]})
        records = records.filter(clause)
    return records


def order_expression(expression, direction, nulls):
    expression = Collate(expression, "C")
    flags = {"nulls_first" if nulls == "first" else "nulls_last": True}
    return expression.desc(**flags) if direction == "desc" else expression.asc(**flags)


def ordered_rows(records, spec, kind):
    ties = ("source_row", "pk") if kind == "import" else ("pk",)
    sort = spec.get("sort")
    if not sort:
        return records.order_by(*ties)
    return records.order_by(
        order_expression(
            KeyTextTransform(sort["field_id"], "values"), sort["direction"], sort["nulls"]
        ),
        *ties,
    )


def database_facets(records, spec):
    records = records.annotate(
        read_facet_value=Collate(KeyTextTransform(spec["field_id"], "values"), "C")
    )
    if spec["value_search"]:
        records = records.filter(read_facet_value__contains=spec["value_search"])
    matched = records.count()
    grouped = records.order_by().values("read_facet_value").annotate(count=Count("pk"))
    distinct = grouped.count()
    grouped = grouped.order_by(
        order_expression(F("read_facet_value"), spec["direction"], spec["nulls"])
    )
    return matched, distinct, grouped
