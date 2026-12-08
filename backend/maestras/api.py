"""Explicit operation registry for the Maestras HTTP adapters."""

from . import batch_api as batch
from . import comparison_api as comparisons
from . import csv_preparation_api as csv_preparation
from . import csv_source_api as csv_sources
from . import home_api as home
from . import impact_api as impacts
from . import read_api as read
from . import responsibility_api as responsibilities
from . import source_api as sources
from . import template_api as templates
from . import write_api as write
from .read_query_api import HANDLERS as READ_QUERY_HANDLERS

HANDLERS = {
    "registerMasterCsvSource": csv_sources.register,
    "prepareMasterCsvImport": csv_preparation.prepare,
    "downloadMasterCsvTemplate": templates.download,
    "archiveMasterSource": write.archive_source,
    "archiveMasterVersion": write.archive_version,
    "getMasterDraftImpact": impacts.impact,
    "getMasterHomeSummary": home.summary,
    "compareMasterDocuments": comparisons.comparison,
    "listMasterResponsibilities": responsibilities.listing,
    "updateMasterResponsibilities": responsibilities.update,
    "listMasterResponsibilityCandidates": responsibilities.candidates,
    "batchMasterDraftRows": batch.draft,
    "batchMasterImportRows": batch.staging,
    "listMasterSourceRows": sources.rows,
    "exportMasterSource": sources.export,
    "getMaster": read.get_master,
    "getMasterResponsibility": read.get_responsibility,
    "updateMasterResponsibility": write.responsibility,
    "listMasterPeriods": read.periods,
    "listMasterSources": read.sources,
    "listMasterDrafts": read.list_drafts,
    "createMasterDraft": write.create_draft,
    "getMasterDraft": read.get_draft,
    "discardMasterDraft": write.discard_draft,
    "listMasterDraftRows": read.draft_rows,
    "createMasterDraftRow": write.change_row,
    "updateMasterDraftRow": write.change_row,
    "deleteMasterDraftRow": write.change_row,
    "createMasterDraftField": write.change_field,
    "updateMasterDraftField": write.change_field,
    "createMasterImport": write.create_import,
    "getMasterImport": read.get_import,
    "discardMasterImport": write.discard_import,
    "listMasterImportRows": read.import_rows,
    "updateMasterImportRow": write.change_import_row,
    "retireMasterImportRow": write.change_import_row,
    "validateMasterImport": write.validate_import,
    "confirmMasterImport": write.confirm_import,
    "validateMasterDraft": write.validate_draft,
    "publishMasterDraft": write.publish,
    "listMasterVersions": read.list_versions,
    "getMasterVersion": read.get_version,
    "listMasterVersionRows": read.version_rows,
    "exportMasterVersion": read.export,
    "exportMasterDraft": read.export,
    "downloadMasterTemplate": read.export,
    "listMasterEvents": read.events,
}

HANDLERS.update(READ_QUERY_HANDLERS)
