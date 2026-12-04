from sqlalchemy import DateTime
from sqlalchemy.types import TypeDecorator

from app.core.timezones import as_utc


class UTCDateTime(TypeDecorator):
    """A DATETIME column that always holds UTC.

    MySQL DATETIME stores no offset and PyMySQL silently drops the one it is
    given, so 10:00+02:00 used to be saved as 10:00. Values are converted to
    UTC before they are written, and values read back are marked as UTC, so
    the application only ever sees aware UTC datetimes.
    """

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        return as_utc(value).replace(tzinfo=None)

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return as_utc(value)
