from django.urls import include, path
from drf_spectacular.views import (
    SpectacularAPIView,
    SpectacularSwaggerView,
)

from core.views import HealthCheckView, backend_root
from support.feedback_views import StudentFeedbackListCreateView

urlpatterns = [
    path("", backend_root, name="backend-root"),
    path("api/health/", HealthCheckView.as_view(), name="health"),
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
    path(
        "api/docs/",
        SpectacularSwaggerView.as_view(url_name="schema"),
        name="api-docs",
    ),
    path("api/", include("student_api.urls")),
    path("api/settings/", include("student_api.settings_urls")),
    path("api/auth/", include("authentication.urls")),
    path("api/users/", include("users.urls")),
    path("api/colleges/", include("colleges.urls")),
    path("api/courses/", include("courses.urls")),
    path("api/assignments/", include("assignments.urls")),
    path("api/submissions/", include("submissions.urls")),
    path("api/admin/", include("admin_api.urls")),
    path("api/support/", include("support.urls")),
    path("api/complaints/", include("support.complaints_urls")),
    path("api/feedback", StudentFeedbackListCreateView.as_view(), name="feedback-create-no-slash"),
    path("api/feedback/", include("support.feedback_urls")),
]
