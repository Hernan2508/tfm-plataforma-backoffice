from django.urls import path

from access.api import endpoint

urlpatterns = [
    path(
        "workloads/pretemporal",
        endpoint({"get": "listPretemporalLoads", "post": "uploadPretemporal"}),
    ),
    path("workloads/pretemporal/<uuid:id>/rows", endpoint({"get": "listPretemporalRows"})),
    path(
        "workloads/pretemporal/<uuid:id>/classification",
        endpoint({"get": "classifyPretemporalLoad"}),
    ),
    path(
        "workloads/batches", endpoint({"get": "listWorkloadBatches", "post": "createWorkloadBatch"})
    ),
    path("workloads/batches/<uuid:id>", endpoint({"get": "getWorkloadBatch"})),
    path("workloads/batches/<uuid:id>/download", endpoint({"get": "downloadWorkloadBatch"})),
]
