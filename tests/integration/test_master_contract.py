"""Guardas estáticas del acuerdo Maestras; no acreditan el comportamiento del servidor."""

import json
import unittest
from pathlib import Path

SPEC = json.loads(
    (Path(__file__).resolve().parents[2] / "contracts/access.openapi.json").read_text(
        encoding="utf-8-sig"
    )
)
ROOT = "/masters/{master_id}"
DRAFT = ROOT + "/drafts/{draft_id}"
IMPORT = DRAFT + "/imports/{import_id}"
SCHEMAS = SPEC["components"]["schemas"]


def resolve(schema):
    while "$ref" in schema:
        reference = schema["$ref"]
        if not reference.startswith("#/components/schemas/"):
            raise AssertionError(f"Referencia no local: {reference}")
        schema = SCHEMAS[reference.rsplit("/", 1)[-1]]
    return schema


def body(path, method="post", content_type="application/json"):
    return resolve(
        SPEC["paths"][path][method]["requestBody"]["content"][content_type]["schema"]
    )


class MasterContractAcceptance(unittest.TestCase):
    def test_staging_actions_require_both_import_and_edit(self):
        path = IMPORT + "/rows/{row_id}"
        for method in ("patch", "delete"):
            self.assertEqual(
                set(SPEC["paths"][path][method]["x-required-capabilities"]),
                {"masters.read", "masters.import", "masters.edit"},
            )
        self.assertEqual(
            SPEC["paths"][path]["delete"]["responses"]["200"]["content"][
                "application/json"
            ]["schema"]["$ref"],
            "#/components/schemas/MasterImport",
        )

    def test_operational_routes_require_resource_read_and_explicit_action(self):
        for path, methods in SPEC["paths"].items():
            if not path.startswith(ROOT):
                continue
            for method, operation in methods.items():
                if method not in ("get", "post", "patch", "delete"):
                    continue
                with self.subTest(path=path, method=method):
                    self.assertIn("masters.read", operation["x-required-capabilities"])
                    self.assertIn(404, {int(code) for code in operation["responses"]})
                    if method != "get":
                        readonly = operation.get("x-read-only") is True
                        if readonly:
                            self.assertEqual(method, "post")
                            self.assertIn(
                                operation["operationId"],
                                {
                                    "queryMasterDraftRows",
                                    "queryMasterVersionRows",
                                    "queryMasterSourceRows",
                                    "queryMasterImportRows",
                                    "queryMasterDraftColumnValues",
                                    "queryMasterVersionColumnValues",
                                    "queryMasterSourceColumnValues",
                                    "queryMasterImportColumnValues",
                                    "previewMasterConflicts",
                                },
                            )
                        else:
                            self.assertTrue(operation["x-csrf-required"])
                            self.assertTrue(
                                any(
                                    parameter["name"] == "X-CSRFToken"
                                    and parameter.get("required")
                                    for parameter in operation["parameters"]
                                )
                            )
                        for content_type in operation["requestBody"]["content"]:
                            request = body(path, method, content_type)
                            if operation["operationId"] == "createMasterJob":
                                for alternative in request.get("oneOf", [request]):
                                    alternative = resolve(alternative)
                                    self.assertIn("request_id", alternative["required"])
                                    if (
                                        alternative["properties"]["kind"]["const"]
                                        == "export"
                                    ):
                                        self.assertIn(
                                            "context", alternative["required"]
                                        )
                                    else:
                                        self.assertIn(
                                            "expected_revision", alternative["required"]
                                        )
                            elif not readonly or "/drafts/" in path:
                                self.assertIn("expected_revision", request["required"])
        for path, method, capability in (
            (ROOT + "/responsibility", "patch", "masters.delegate"),
            (DRAFT + "/rows", "post", "masters.edit"),
            (DRAFT + "/fields", "post", "masters.structure"),
            (DRAFT + "/imports", "post", "masters.import"),
            (DRAFT + "/publish", "post", "masters.publish"),
            (DRAFT + "/export", "get", "masters.export"),
        ):
            self.assertIn(
                capability, SPEC["paths"][path][method]["x-required-capabilities"]
            )

    def test_field_values_are_uuid_keyed_original_text(self):
        values = body(DRAFT + "/rows")["properties"]["values"]
        self.assertEqual(values["propertyNames"]["format"], "uuid")
        self.assertEqual(
            set(values["additionalProperties"]["type"]), {"string", "null"}
        )
        self.assertEqual(
            SCHEMAS["MasterField"]["properties"]["type"]["enum"], ["string"]
        )

    def test_import_replace_and_confirm_bind_both_revisions_and_request(self):
        create = body(DRAFT + "/imports")
        self.assertFalse(create["additionalProperties"])
        self.assertEqual(create["properties"]["mode"]["enum"], ["replace"])
        upload = body(DRAFT + "/imports", content_type="multipart/form-data")
        self.assertEqual(set(upload["required"]), {"expected_revision", "mode", "file"})
        confirm = body(IMPORT + "/confirm")
        self.assertEqual(
            set(confirm["required"]),
            {
                "expected_revision",
                "expected_draft_revision",
                "request_id",
                "confirm_replace",
            },
        )
        self.assertEqual(confirm["properties"]["request_id"]["format"], "uuid")
        self.assertIs(confirm["properties"]["confirm_replace"]["const"], True)
        self.assertFalse(confirm["additionalProperties"])

    def test_staging_has_edit_and_retirement_with_both_revisions(self):
        path = IMPORT + "/rows/{row_id}"
        edit = body(path, "patch")
        self.assertEqual(
            set(edit["required"]),
            {"expected_revision", "expected_draft_revision", "values"},
        )
        # Retirada de staging acordada; este guard debe fallar si el contrato la omite.
        self.assertIn(
            "delete",
            SPEC["paths"][path],
            "Falta retirada de fila de staging en el contrato acordado",
        )
        self.assertEqual(
            set(body(path, "delete")["required"]),
            {"expected_revision", "expected_draft_revision"},
        )
        self.assertEqual(
            SPEC["paths"][path]["delete"]["operationId"], "retireMasterImportRow"
        )
        self.assertIn("source_row_number", SCHEMAS["MasterImportRow"]["required"])

    def test_source_and_base_version_are_exclusive_when_creating_draft(self):
        create = body(ROOT + "/drafts")
        self.assertEqual(
            set(create["not"]["required"]), {"source_id", "base_version_id"}
        )
        self.assertEqual(create["properties"]["source_id"]["format"], "uuid")

    def test_structure_requires_password_and_cannot_add_key_columns(self):
        create = body(DRAFT + "/fields")
        self.assertEqual(
            set(create["required"]), {"expected_revision", "current_password", "field"}
        )
        self.assertTrue(create["properties"]["current_password"]["writeOnly"])
        self.assertIs(
            create["properties"]["field"]["properties"]["is_key"]["const"], False
        )
        retire = body(DRAFT + "/fields/{field_id}", "patch")
        self.assertIs(retire["properties"]["retired"]["const"], True)
        self.assertIn("current_password", retire["required"])

    def test_publications_are_immutable_and_corrected_via_new_draft(self):
        version = ROOT + "/versions/{version_id}"
        self.assertNotIn("patch", SPEC["paths"][version])
        self.assertNotIn("delete", SPEC["paths"][version])
        publish = body(DRAFT + "/publish")
        self.assertEqual(
            set(publish["required"]),
            {"expected_revision", "request_id", "period", "reason"},
        )
        self.assertEqual(publish["properties"]["request_id"]["format"], "uuid")
        self.assertEqual(
            publish["properties"]["period"]["pattern"],
            r"^\d{4}-(0[1-9]|1[0-2])(-(0[1-9]|[12][0-9]|3[01]))?$",
        )
        self.assertIn("base_version_id", body(ROOT + "/drafts")["properties"])
        exported = SPEC["paths"][version + "/export"]["get"]["responses"]["200"][
            "content"
        ]
        self.assertIn(
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            exported,
        )

    def test_staging_filters_and_diagnostics_do_not_copy_values(self):
        parameters = {
            parameter["name"]: parameter
            for parameter in SPEC["paths"][IMPORT + "/rows"]["get"]["parameters"]
        }
        self.assertEqual(
            parameters["issue"]["schema"]["enum"], ["all", "error", "warning"]
        )
        self.assertIn("q", parameters)
        diagnostic = SCHEMAS["MasterDiagnostic"]
        self.assertEqual(
            set(diagnostic["properties"]),
            {"code", "severity", "row_ids", "field_ids", "count"},
        )
        self.assertEqual(diagnostic["properties"]["row_ids"]["maxItems"], 100)
        self.assertEqual(diagnostic["properties"]["field_ids"]["maxItems"], 100)

    def test_publication_notice_has_authorized_internal_version_destination(self):
        notice = SCHEMAS["Notification"]["properties"]
        self.assertIn("master.published", notice["kind"]["enum"])
        destinations = notice["target_url"]["anyOf"]
        self.assertIn({"const": "/profile"}, destinations)
        self.assertTrue(
            any(
                "/masters/" in variant.get("pattern", "")
                and "/versions/" in variant.get("pattern", "")
                for variant in destinations
            )
        )
