"""Short codes that pair the tool on a user's computer with their account.

The tool asks for a code, the signed-in user types it into the web page, and the
tool then collects a connection token. The browser sends only the SHA-256 of the
code, and only that hash is kept, in memory: the server is a single process,
codes live for minutes, and after a restart the user simply runs `login` again.
Every method is called on the event loop.
"""

import hashlib
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from .models import AgentHello

# No 0/O or 1/I, so a code read off a terminal cannot be mistyped.
ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
LENGTH = 12
MINUTES = 10
CAPACITY = 1000


@dataclass
class Login:
    secret_sha256: str
    hello: AgentHello
    expires_at: datetime
    # Set while a browser is connecting the code, so it can be used only once.
    claimed: bool = False
    connection: dict | None = None


def fingerprint(code: str) -> str:
    return hashlib.sha256(code.encode()).hexdigest()


class Logins:
    def __init__(self):
        # Keyed by the code's fingerprint.
        self.pending: dict[str, Login] = {}

    def _drop_expired(self):
        now = datetime.now(UTC)
        for code in [code for code, login in self.pending.items() if login.expires_at <= now]:
            del self.pending[code]

    def start(self, hello: AgentHello, secret_sha256: str) -> tuple[str, str] | None:
        """(code, expiry), or None when too many logins are already waiting."""
        self._drop_expired()
        if len(self.pending) >= CAPACITY:
            return None
        code = "".join(secrets.choice(ALPHABET) for _ in range(LENGTH))
        expires_at = datetime.now(UTC) + timedelta(minutes=MINUTES)
        self.pending[fingerprint(code)] = Login(secret_sha256, hello, expires_at)
        return code, expires_at.isoformat()

    def find(self, code: str) -> Login | None:
        return self._waiting(fingerprint(code))

    def _waiting(self, code_sha256: str) -> Login | None:
        self._drop_expired()
        return self.pending.get(code_sha256)

    def claim(self, code_sha256: str) -> Login | None:
        login = self._waiting(code_sha256)
        if not login or login.claimed:
            return None
        login.claimed = True
        return login
