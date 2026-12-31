import asyncio

import httpx
import pytest

from cascadegraph_runtime import keepalive


def test_pings_only_when_the_host_gives_a_public_url(monkeypatch):
    monkeypatch.delenv("RENDER_EXTERNAL_URL", raising=False)
    monkeypatch.delenv("CASCADEGRAPH_KEEPALIVE_MINUTES", raising=False)
    assert keepalive.settings() is None
    monkeypatch.setenv("RENDER_EXTERNAL_URL", "https://example.onrender.com/")
    assert keepalive.settings() == ("https://example.onrender.com/api/healthz", 600)
    monkeypatch.setenv("CASCADEGRAPH_KEEPALIVE_MINUTES", "0")
    assert keepalive.settings() is None


def test_keeps_pinging_after_a_failed_request(monkeypatch):
    seen = []

    def handler(request):
        seen.append(str(request.url))
        if len(seen) == 1:
            raise httpx.ConnectError("unreachable")
        return httpx.Response(200)

    client = httpx.AsyncClient
    monkeypatch.setattr(keepalive.httpx, "AsyncClient",
                        lambda **options: client(transport=httpx.MockTransport(handler), **options))

    async def scenario():
        task = asyncio.create_task(keepalive.run("https://example.test/api/healthz", 0.001))
        async with asyncio.timeout(5):
            while len(seen) < 3:
                await asyncio.sleep(0.001)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

    asyncio.run(scenario())
    assert seen[:3] == ["https://example.test/api/healthz"] * 3
