HUSTLER_ACCOUNT_TYPES = {"hustler", "external", "independent"}


def _account_value(user, *keys, default=None):
    if isinstance(user, dict):
        for key in keys:
            if user.get(key) is not None and user.get(key) != "":
                return user[key]
        return default
    for key in keys:
        value = getattr(user, key, None)
        if value is not None and value != "":
            return value
    return default


def is_hustler_account(user):
    return (
        user is not None
        and _account_value(user, "role") == "student"
        and _account_value(user, "studentType", "student_type") != "college"
        and _account_value(user, "accountType", "account_type")
        in HUSTLER_ACCOUNT_TYPES
    )


def normalize_account_type(user):
    if is_hustler_account(user):
        return "hustler"
    return _account_value(user, "accountType", "account_type")


def hustler_authentication_error(user):
    if not is_hustler_account(user):
        return None

    approval_status = str(
        _account_value(user, "approvalStatus", "approval_status", default="") or ""
    ).strip().lower()
    account_status = str(_account_value(user, "status", default="") or "").strip().lower()
    if approval_status == "rejected" or account_status == "rejected":
        return "This Hustler registration was rejected. Contact an administrator for assistance."
    if not _account_value(user, "is_active", "isActive", default=True):
        return "This Hustler account is inactive."
    return None


def hustler_access_error(user):
    if not is_hustler_account(user):
        return None

    approval_status = str(
        _account_value(user, "approvalStatus", "approval_status", default="") or ""
    ).strip().lower()
    account_status = str(_account_value(user, "status", default="") or "").strip().lower()
    if approval_status == "rejected" or account_status == "rejected":
        return "This Hustler registration was rejected. Contact an administrator for assistance."
    if approval_status != "approved" or account_status == "pending":
        return "Your Hustler account is pending administrator approval."
    if not _account_value(user, "is_active", "isActive", default=True):
        return "This Hustler account is inactive."
    return None
