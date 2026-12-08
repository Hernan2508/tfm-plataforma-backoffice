"""HTTP projection of explicit supervisor assignments."""

from .http_helpers import operation_context
from .team_services import assign_supervisor, assignment_state


def person(user):
    return {"id": str(user.pk), "display_name": user.display_name}


def assignment_dto(assignment):
    if assignment is None:
        return None
    return {
        "id": str(assignment.pk),
        "area_id": str(assignment.area_id),
        "supervisor_id": str(assignment.supervisor_id),
        "member_id": str(assignment.member_id),
        "started_at": assignment.started_at.isoformat(),
    }


def get_assignment(request, data, user_id):
    _, target, area, supervisors, current, eligible = assignment_state(
        operation_context(request), user_id
    )
    return {
        "user_id": str(target.pk),
        "revision": target.access_revision,
        "scope_id": str(area.scope_id),
        "area": {"id": str(area.pk), "code": area.code, "name": area.name},
        "current_assignment": assignment_dto(current),
        "eligible_supervisors": [person(user) for user in supervisors] if eligible else [],
        "available_actions": ["assign_supervisor"] if eligible or current else [],
    }, 200


def update_assignment(request, data, user_id):
    target, assignment = assign_supervisor(operation_context(request), user_id, data)
    return {
        "user_id": str(target.pk),
        "revision": target.access_revision,
        "current_assignment": assignment_dto(assignment),
    }, 200
