"""Declared nested routes, independently checked against the shared contract."""

from django.urls import path

from access.api import endpoint

PREFIX = "masters/<uuid:master_id>"
DRAFT = PREFIX + "/drafts/<uuid:draft_id>"
IMPORT = DRAFT + "/imports/<uuid:import_id>"
VERSION = PREFIX + "/versions/<uuid:version_id>"


def bind(route, **methods):
    return path(route, endpoint(methods, resource_argument="master_id"))


urlpatterns = [
    bind(PREFIX + "/csv-sources", post="registerMasterCsvSource"),
    bind(PREFIX + "/csv-imports", post="prepareMasterCsvImport"),
    bind(PREFIX + "/template.csv", get="downloadMasterCsvTemplate"),
    bind(PREFIX + "/sources/<uuid:source_id>/archive", post="archiveMasterSource"),
    bind(VERSION + "/archive", post="archiveMasterVersion"),
    bind(DRAFT + "/impact", get="getMasterDraftImpact"),
    bind("masters/home-summary", get="getMasterHomeSummary"),
    bind(PREFIX, get="getMaster"),
    bind(PREFIX + "/comparison", get="compareMasterDocuments"),
    bind(
        PREFIX + "/responsibilities",
        get="listMasterResponsibilities",
        post="updateMasterResponsibilities",
    ),
    bind(PREFIX + "/responsibilities/candidates", get="listMasterResponsibilityCandidates"),
    bind(
        PREFIX + "/responsibility",
        get="getMasterResponsibility",
        patch="updateMasterResponsibility",
    ),
    bind(PREFIX + "/periods", get="listMasterPeriods"),
    bind(PREFIX + "/sources", get="listMasterSources"),
    bind(PREFIX + "/sources/<uuid:source_id>/rows", get="listMasterSourceRows"),
    bind(PREFIX + "/sources/<uuid:source_id>/export", get="exportMasterSource"),
    bind(PREFIX + "/events", get="listMasterEvents"),
    bind(PREFIX + "/drafts", get="listMasterDrafts", post="createMasterDraft"),
    bind(DRAFT, get="getMasterDraft"),
    bind(DRAFT + "/discard", post="discardMasterDraft"),
    bind(DRAFT + "/rows", get="listMasterDraftRows", post="createMasterDraftRow"),
    bind(DRAFT + "/rows/batch", post="batchMasterDraftRows"),
    bind(
        DRAFT + "/rows/<uuid:row_id>", patch="updateMasterDraftRow", delete="deleteMasterDraftRow"
    ),
    bind(DRAFT + "/fields", post="createMasterDraftField"),
    bind(DRAFT + "/fields/<uuid:field_id>", patch="updateMasterDraftField"),
    bind(DRAFT + "/imports", post="createMasterImport"),
    bind(IMPORT, get="getMasterImport"),
    bind(IMPORT + "/discard", post="discardMasterImport"),
    bind(IMPORT + "/rows", get="listMasterImportRows"),
    bind(IMPORT + "/rows/batch", post="batchMasterImportRows"),
    bind(
        IMPORT + "/rows/<uuid:row_id>",
        patch="updateMasterImportRow",
        delete="retireMasterImportRow",
    ),
    bind(IMPORT + "/validate", post="validateMasterImport"),
    bind(IMPORT + "/confirm", post="confirmMasterImport"),
    bind(DRAFT + "/validate", post="validateMasterDraft"),
    bind(DRAFT + "/publish", post="publishMasterDraft"),
    bind(DRAFT + "/export", get="exportMasterDraft"),
    bind(DRAFT + "/template", get="downloadMasterTemplate"),
    bind(PREFIX + "/versions", get="listMasterVersions"),
    bind(VERSION, get="getMasterVersion"),
    bind(VERSION + "/rows", get="listMasterVersionRows"),
    bind(VERSION + "/export", get="exportMasterVersion"),
]

for route_prefix, kind in (
    (DRAFT, "Draft"),
    (IMPORT, "Import"),
    (VERSION, "Version"),
    (PREFIX + "/sources/<uuid:source_id>", "Source"),
):
    urlpatterns.extend(
        [
            bind(route_prefix + "/rows/query", post=f"queryMaster{kind}Rows"),
            bind(route_prefix + "/column-values", post=f"queryMaster{kind}ColumnValues"),
        ]
    )
