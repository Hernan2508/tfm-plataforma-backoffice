"""Regression for the unnecessary scope lookup in the synthetic catalog."""

import uuid
from unittest.mock import Mock, patch

from django.test import SimpleTestCase

from access.context import OperationContext
from access.models import Grant, Master, Scope
from access.queries import list_masters


class CatalogQueryTests(SimpleTestCase):
    def test_catalog_uses_known_scope_id_without_fetching_scope(self):
        scope_id = uuid.uuid4()
        master = Master(id=uuid.uuid4(), scope_id=scope_id, name="Sintética")
        context = OperationContext(uuid.uuid4(), 0, uuid.uuid4())
        scoped_grants = Mock()
        scoped_grants.filter.return_value = scoped_grants
        scoped_grants.values_list.return_value.distinct.return_value = ["masters.read"]
        with (
            patch("access.queries.Master.objects.all", return_value=[master]),
            patch("access.queries.grants", return_value=scoped_grants),
            patch("access.queries.resolve_actor", return_value=object()),
        ):
            catalog = list_masters(context)
        scoped_grants.filter.assert_any_call(scope_id=scope_id, capability__startswith="masters.")
        self.assertEqual(catalog[0]["scope_id"], str(scope_id))
        self.assertEqual(catalog[0]["available_operations"], [])
        self.assertNotIn("scope", master._state.fields_cache)

    def test_scope_id_filter_has_identical_sql_to_related_scope_filter(self):
        scope_id = uuid.uuid4()
        by_object = Grant.objects.filter(
            scope=Scope(id=scope_id), capability__startswith="masters."
        )
        by_id = Grant.objects.filter(scope_id=scope_id, capability__startswith="masters.")
        self.assertEqual(by_object.query.sql_with_params(), by_id.query.sql_with_params())
