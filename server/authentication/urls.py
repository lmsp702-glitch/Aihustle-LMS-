from django.urls import path, re_path

from authentication.views import (
    CollegeAdminCreateView,
    GoogleLoginView,
    GoogleRegistrationView,
    LoginTwoFactorCancelView,
    LoginTwoFactorResendView,
    LoginTwoFactorVerifyView,
    LoginView,
    MeView,
    RefreshView,
    RegisterView,
    DashboardSessionView,
    ForgotPasswordView,
    RegistrationEmailSendView,
    RegistrationEmailVerifyView,
    ResetPasswordTokenValidateView,
    ResetPasswordView,
    UsernameAvailabilityView,
)

urlpatterns = [
    path("register/", RegisterView.as_view(), name="register"),
    path("login/", LoginView.as_view(), name="login"),
    path("two-factor/verify", LoginTwoFactorVerifyView.as_view(), name="auth-two-factor-verify"),
    path("two-factor/resend", LoginTwoFactorResendView.as_view(), name="auth-two-factor-resend"),
    path("two-factor/cancel", LoginTwoFactorCancelView.as_view(), name="auth-two-factor-cancel"),
    path("check-username", UsernameAvailabilityView.as_view(), name="check-username"),
    path(
        "registration/email/send",
        RegistrationEmailSendView.as_view(),
        name="registration-email-send",
    ),
    path(
        "registration/email/verify",
        RegistrationEmailVerifyView.as_view(),
        name="registration-email-verify",
    ),
    path("forgot-password", ForgotPasswordView.as_view(), name="forgot-password"),
    path(
        "reset-password/validate",
        ResetPasswordTokenValidateView.as_view(),
        name="reset-password-validate",
    ),
    path("reset-password", ResetPasswordView.as_view(), name="reset-password"),
    path("dashboard/<str:role>", DashboardSessionView.as_view(), name="dashboard-session"),
    path("google/register", GoogleRegistrationView.as_view(), name="google-register"),
    re_path(r"^google/?$", GoogleLoginView.as_view(), name="google-login"),
    path("refresh/", RefreshView.as_view(), name="refresh"),
    path("me/", MeView.as_view(), name="auth-me"),
    path(
        "college-admin/",
        CollegeAdminCreateView.as_view(),
        name="college-admin-create",
    ),
]
