from django.urls import path

from support.feedback_views import (
    AdminFeedbackListView,
    AdminFeedbackReplyView,
    StudentFeedbackListCreateView,
    StudentFeedbackMineView,
)

urlpatterns = [
    path("", StudentFeedbackListCreateView.as_view(), name="feedback-create"),
    path("mine", StudentFeedbackMineView.as_view(), name="feedback-mine"),
    path("admin", AdminFeedbackListView.as_view(), name="feedback-admin-list"),
    path(
        "admin/<str:feedback_id>/replies",
        AdminFeedbackReplyView.as_view(),
        name="feedback-admin-reply",
    ),
]
