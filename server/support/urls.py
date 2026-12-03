from django.urls import path

from support.views import (
    AdminSupportHandlerListView,
    AdminSupportTicketAssignmentView,
    AdminSupportTicketAttachmentView,
    AdminSupportTicketDetailView,
    AdminSupportTicketListView,
    AdminSupportTicketPriorityView,
    AdminSupportTicketReplyView,
    AdminSupportTicketStatusView,
    StudentSupportTicketAttachmentView,
    StudentSupportTicketDetailView,
    StudentSupportTicketListView,
    StudentSupportTicketReplyView,
    SupportTicketListCreateView,
)

urlpatterns = [
    path("tickets", SupportTicketListCreateView.as_view(), name="support-tickets-create"),
    path("tickets/mine", StudentSupportTicketListView.as_view(), name="support-tickets-mine"),
    path(
        "tickets/mine/<str:ticket_id>",
        StudentSupportTicketDetailView.as_view(),
        name="support-ticket-mine-detail",
    ),
    path(
        "tickets/mine/<str:ticket_id>/replies",
        StudentSupportTicketReplyView.as_view(),
        name="support-ticket-mine-reply",
    ),
    path(
        "tickets/mine/<str:ticket_id>/attachment",
        StudentSupportTicketAttachmentView.as_view(),
        name="support-ticket-mine-attachment",
    ),
    path(
        "admin/tickets/handlers",
        AdminSupportHandlerListView.as_view(),
        name="support-admin-handlers",
    ),
    path(
        "admin/tickets",
        AdminSupportTicketListView.as_view(),
        name="support-admin-tickets",
    ),
    path(
        "admin/tickets/<str:ticket_id>",
        AdminSupportTicketDetailView.as_view(),
        name="support-admin-ticket-detail",
    ),
    path(
        "admin/tickets/<str:ticket_id>/replies",
        AdminSupportTicketReplyView.as_view(),
        name="support-admin-ticket-reply",
    ),
    path(
        "admin/tickets/<str:ticket_id>/status",
        AdminSupportTicketStatusView.as_view(),
        name="support-admin-ticket-status",
    ),
    path(
        "admin/tickets/<str:ticket_id>/priority",
        AdminSupportTicketPriorityView.as_view(),
        name="support-admin-ticket-priority",
    ),
    path(
        "admin/tickets/<str:ticket_id>/assignment",
        AdminSupportTicketAssignmentView.as_view(),
        name="support-admin-ticket-assignment",
    ),
    path(
        "admin/tickets/<str:ticket_id>/attachment",
        AdminSupportTicketAttachmentView.as_view(),
        name="support-admin-ticket-attachment",
    ),
]
