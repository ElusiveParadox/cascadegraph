"""Keep a free host that sleeps when idle awake by requesting our own public URL."""

import asyncio
import logging
import os

import httpx

logger = logging.getLogger("cascadegraph")


def settings():
    """(health URL, seconds between pings), or None when there is nothing to ping.

    Render sets RENDER_EXTERNAL_URL itself, so local runs and other hosts stay quiet.
    """
    base = os.getenv("RENDER_EXTERNAL_URL", "").rstrip("/")
    minutes = float(os.getenv("CASCADEGRAPH_KEEPALIVE_MINUTES", "10"))
    if not base or not minutes > 0:
        return None
    # The liveness route never touches storage, so a sleeping database stays asleep.
    return base + "/api/healthz", minutes * 60


async def run(url, seconds):
    async with httpx.AsyncClient(timeout=30) as client:
        while True:
            await asyncio.sleep(seconds)
            try:
                (await client.get(url)).raise_for_status()
            except httpx.HTTPError:
                logger.warning('{"event": "keepalive_failed"}')
