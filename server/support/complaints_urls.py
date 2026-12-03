from django.urls import path

from support.views import (
    AdminComplaintDetailView,
    AdminComplaintListView,
    AdminComplaintReplyView,
    AdminComplaintStatusView,
    ComplaintListCreateView,
    ComplaintProfileView,
    EmailSupportView,
    StudentComplaintDetailView,
    StudentComplaintListView,
)

urlpatterns = [
    path("", ComplaintListCreateView.as_view(), name="complaints-create"),
    path("profile", ComplaintProfileView.as_view(), name="complaints-profile"),
    path("email-support", EmailSupportView.as_view(), name="complaints-email-support"),
    path("mine", StudentComplaintListView.as_view(), name="complaints-mine"),
    path("mine/<str:complaint_id>", StudentComplaintDetailView.as_view(), name="complaints-mine-detail"),
    path("admin", AdminComplaintListView.as_view(), name="complaints-admin-list"),
    path("admin/<str:complaint_id>", AdminComplaintDetailView.as_view(), name="complaints-admin-detail"),
    path(
        "admin/<str:complaint_id>/replies",
        AdminComplaintReplyView.as_view(),
        name="complaints-admin-reply",
    ),
    path(
        "admin/<str:complaint_id>/status",
        AdminComplaintStatusView.as_view(),
        name="complaints-admin-status",
    ),
]
