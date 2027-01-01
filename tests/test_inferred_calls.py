import asyncio

from cascadegraph_runtime.analysis import analyze
from cascadegraph_runtime.models import Scenario
from cascadegraph_runtime.simulation import simulate

COMPOSE = """services:
  web:
    build: ./web
    environment:
      A_URL: http://a:8000
      B_URL: http://b:8000
  a:
    build: ./a
  b:
    build: ./b
  db:
    image: postgres:16
"""
HEADER = """import os
import requests
from requests.adapters import HTTPAdapter
from tenacity import retry, stop_after_attempt
from urllib3.util.retry import Retry
A = os.getenv("A_URL", "http://a:8000")
B = os.environ.get("B_URL")
"""
SESSION = """session = requests.Session()
session.mount("http://", HTTPAdapter(max_retries=Retry(total=2, status_forcelist=[503])))
"""


def run(body):
    return asyncio.run(analyze({"docker-compose.yml": COMPOSE, "web/app.py": HEADER + body}, "x", "archive"))


def bindings(a):
    symbols = {p.id: p.symbol for p in a.policies}
    return {e.target: [symbols[i] for i in e.policy_ids] for e in a.edges}


def test_decorated_calls_are_found_and_bound():
    a = run("""
@retry(stop=stop_after_attempt(3))
def get_a():
    return requests.get(f"{A}/x", timeout=2)

@retry(stop=stop_after_attempt(2))
def get_b():
    return requests.get(B + "/y", timeout=2)
""")
    assert bindings(a) == {"a": ["get_a"], "b": ["get_b"]}
    assert "requests.get" in a.edges[0].evidence[-1].excerpt


def test_retrying_session_binds_only_get_calls():
    a = run(SESSION + """
def read():
    return session.get(f"{A}/x")
def write():
    return session.post(f"{B}/y")
""")
    assert bindings(a) == {"a": ["line_9"], "b": []}


def test_ambiguous_wrapping_is_left_for_the_user():
    mixed = run("""
@retry(stop=stop_after_attempt(3))
def retried():
    return requests.get(f"{A}/x")

def plain():
    return requests.get(f"{A}/y")
""")
    shared = run(SESSION + """
def read():
    return session.get(f"{A}/x"), session.get(f"{B}/y")
""")
    nested = run("""
def inner():
    return requests.get(f"{A}/x")

@retry(stop=stop_after_attempt(3))
def outer():
    return inner()
""")
    assert bindings(mixed) == {"a": []}
    assert bindings(shared) == {"a": [], "b": []}
    assert bindings(nested) == {"a": []}
    assert any(f.title == "Policy binding needs declaration" for f in mixed.findings)


def test_lookups_that_are_not_http_calls_add_no_edge():
    a = run("""
cache = {}
def read():
    return cache.get(f"{A}/x")
""")
    assert a.edges == []


def test_uncalled_database_does_not_hide_the_entry_and_hangs_outlast_code_timeouts():
    a = run("""
@retry(stop=stop_after_attempt(2))
def get_a():
    return requests.get(f"{A}/x", timeout=2)
""")
    result = simulate(a, Scenario(mode="timeout", requests=3, per_attempt_timeout_ms=100,
                                  fault_latency_ms=0, deadline_ms=30000))
    assert result["failed"] == 3
    assert result["retry_attempts"] == 3
