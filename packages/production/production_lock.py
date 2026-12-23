"""Wait for a shared local resource without blocking the workflow event loop."""

import asyncio
from contextlib import asynccontextmanager
import fcntl
import os


@asynccontextmanager
async def exclusive(path):
    # Never unlink the lock. Waiters must continue to agree on the same inode.
    path.parent.mkdir(parents=True, exist_ok=True)
    with os.fdopen(os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "w") as handle:
        while True:
            try:
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                await asyncio.sleep(0.25)
        yield
