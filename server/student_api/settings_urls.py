from django.urls import path

from student_api.settings_views import (
    SettingsAccountDeleteView,
    SettingsDataExportView,
    SettingsEmailChangeRequestView,
    SettingsEmailChangeVerifyView,
    SettingsPasswordView,
    SettingsProfileView,
    SettingsRootView,
    SettingsTwoFactorCancelView,
    SettingsTwoFactorChallengeView,
    SettingsTwoFactorResendView,
    SettingsTwoFactorVerifyView,
    SettingsUsernameAvailabilityView,
)


urlpatterns = [
    path("", SettingsRootView.as_view(), name="settings-root"),
    path("username-availability", SettingsUsernameAvailabilityView.as_view(), name="settings-username-availability"),
    path("profile", SettingsProfileView.as_view(), name="settings-profile"),
    path("email-change/request", SettingsEmailChangeRequestView.as_view(), name="settings-email-change-request"),
    path("email-change/verify", SettingsEmailChangeVerifyView.as_view(), name="settings-email-change-verify"),
    path("password", SettingsPasswordView.as_view(), name="settings-password"),
    path("two-factor/challenge", SettingsTwoFactorChallengeView.as_view(), name="settings-two-factor-challenge"),
    path("two-factor/resend", SettingsTwoFactorResendView.as_view(), name="settings-two-factor-resend"),
    path("two-factor/verify", SettingsTwoFactorVerifyView.as_view(), name="settings-two-factor-verify"),
    path("two-factor/cancel", SettingsTwoFactorCancelView.as_view(), name="settings-two-factor-cancel"),
    path("data-export", SettingsDataExportView.as_view(), name="settings-data-export"),
    path("account", SettingsAccountDeleteView.as_view(), name="settings-account-delete"),
]
