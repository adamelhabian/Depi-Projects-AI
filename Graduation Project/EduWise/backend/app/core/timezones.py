from datetime import datetime, timezone


def as_utc(value: datetime) -> datetime:
    """Return value as an aware UTC datetime.

    A value without an offset is taken to be UTC already; any other offset is
    converted, so 10:00+02:00 becomes 08:00+00:00.
    """
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)
