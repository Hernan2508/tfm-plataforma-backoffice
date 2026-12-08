from django.urls import path

from access.api import endpoint

urlpatterns = [
    path("jobs", endpoint({"get": "listOwnOperationJobs"})),
    path(
        "masters/<uuid:master_id>/conflicts/preview",
        endpoint({"post": "previewMasterConflicts"}, resource_argument="master_id"),
    ),
    path(
        "masters/<uuid:master_id>/drafts/<uuid:draft_id>/imports/<uuid:import_id>/diagnostics",
        endpoint({"get": "listMasterImportDiagnostics"}, resource_argument="master_id"),
    ),
    path(
        "masters/<uuid:master_id>/drafts/<uuid:draft_id>/imports/<uuid:import_id>/diagnostics/report-jobs",
        endpoint({"post": "createMasterImportDiagnosticsReportJob"}, resource_argument="master_id"),
    ),
    path(
        "masters/<uuid:master_id>/jobs",
        endpoint({"post": "createMasterJob"}, resource_argument="master_id"),
    ),
    path("jobs/<uuid:job_id>", endpoint({"get": "getOperationJob"}, resource_argument="job_id")),
    path(
        "jobs/<uuid:job_id>/cancel",
        endpoint({"post": "cancelOperationJob"}, resource_argument="job_id"),
    ),
    path(
        "jobs/<uuid:job_id>/download",
        endpoint({"get": "downloadOperationJob"}, resource_argument="job_id"),
    ),
]
