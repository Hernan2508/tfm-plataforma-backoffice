from rest_framework import serializers

from .models import Notification


class NotificationSerializer(serializers.ModelSerializer):
    master_context = serializers.SerializerMethodField()

    def get_master_context(self, obj):
        return self.context.get("master_contexts", {}).get(obj.event_id)

    class Meta:
        model = Notification
        fields = [
            "id",
            "kind",
            "title",
            "message",
            "target_url",
            "created_at",
            "read_at",
            "master_context",
        ]
