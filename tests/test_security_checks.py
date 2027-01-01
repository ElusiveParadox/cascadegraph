import asyncio
import json

from cascadegraph_runtime.analysis import analyze
from cascadegraph_runtime.security import redact
from cascadegraph_runtime.security_checks import scan_compose

SECRETS = ["hunter2", "correct horse", "abc123live", "urlpass99", "list secret value", "fallbackpw"]

FLAWED = """services:
  user-service:
    build: .
    privileged: true
    ports: ["8000:8000"]
    environment:
      - DB_USER=admin
      - DB_PASSWORD=hunter2
      - API_KEY=abc123live
      - DEBUG=True
    volumes:
      - .:/app
  worker:
    image: worker
    network_mode: host
    cap_add: [SYS_ADMIN]
    environment:
      SECRET_KEY: "correct horse battery"
      DATABASE_URL: postgres://admin:urlpass99@db:5432/app
      ADMIN_TOKEN: ${ADMIN_TOKEN:-fallbackpw}
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - type: bind
        source: /
        target: /host
  quoted:
    image: quoted
    environment:
      - "SMTP_PASSWORD=list secret value"
"""

SAFE = """services:
  api:
    image: api
    privileged: false
    cap_drop: [ALL]
    environment:
      DB_PASSWORD: ${DB_PASSWORD}
      API_KEY: ${API_KEY:?required}
      TOKEN_URL: https://auth.example.test/token
      SECRET_FILE: /run/secrets/key
      ACCESS_TOKEN_EXPIRE_MINUTES: "30"
      PASSWORD:
      DEBUG: "false"
    volumes: ["data:/var/lib/data", "./config:/etc/app:ro", "/etc/localtime:/etc/localtime:ro", "/var/cache/app"]
volumes:
  data:
"""


def run(files):
    return asyncio.run(analyze(files, "t", "archive"))


def test_serious_compose_problems_are_reported_with_their_line():
    findings = [f for f in run({"compose.yaml": FLAWED}).findings if f.category == "security"]
    seen = sorted((f.title, f.detail.split(":")[0], f.severity) for f in findings)
    assert seen == sorted([
        ("Privileged container", "user-service", "error"),
        ("Secret written in the Compose file", "user-service", "error"),
        ("Secret written in the Compose file", "user-service", "error"),
        ("Debug mode enabled", "user-service", "warning"),
        ("Whole project directory mounted", "user-service", "warning"),
        ("Host network shared", "worker", "warning"),
        ("Powerful Linux capability added", "worker", "error"),
        ("Secret written in the Compose file", "worker", "error"),
        ("Password written in a connection URL", "worker", "error"),
        ("Secret written in the Compose file", "worker", "error"),
        ("Docker socket mounted", "worker", "error"),
        ("Sensitive host directory mounted", "worker", "error"),
        ("Secret written in the Compose file", "quoted", "error"),
    ])
    lines = FLAWED.splitlines()
    privileged = next(f for f in findings if f.title == "Privileged container")
    assert lines[privileged.evidence[0].line_start - 1].strip() == "privileged: true"


def test_no_secret_value_reaches_the_saved_analysis():
    saved = json.dumps(run({"compose.yaml": FLAWED}).model_dump())
    assert not [secret for secret in SECRETS if secret in saved]
    assert "DB_PASSWORD=[REDACTED]" in saved


def test_masking_keeps_line_numbers_for_multiline_secrets():
    text = "services:\n  a:\n    environment:\n      PASSWORD: |\n        first\n        second\n    privileged: true\n"
    findings, shown = scan_compose("compose.yaml", text)
    assert "first" not in shown and "second" not in shown
    assert shown.count("\n") == text.count("\n")
    assert findings[0]["evidence"][0].line_start == 7


def test_careful_configuration_has_no_security_findings():
    assert scan_compose("compose.yaml", SAFE)[0] == []


def test_security_findings_do_not_mark_the_analysis_incomplete():
    files = {
        "compose.yaml": "services:\n  a:\n    build: ./a\n    privileged: true\n  b:\n    build: ./b\n",
        "cascadegraph.yaml": "version: 1\nedges:\n  - source: a\n    target: b\n",
    }
    result = run(files)
    assert result.status == "succeeded"
    assert [f.title for f in result.findings] == ["Privileged container"]


def test_override_files_are_checked_and_unreadable_ones_are_not_called_clean():
    result = run({"compose.yaml": "services: {}\n", "docker-compose.prod.yml": "a: 1\n---\nb: 2\n"})
    assert any(f.title == "Security checks could not read a Compose file" for f in result.findings)


def test_redaction_covers_compound_names_quoted_values_and_url_passwords():
    for line in ["SECRET_KEY=hunter2", "AWS_SECRET_ACCESS_KEY: hunter2", 'DB_PASSWORD: "correct hunter2 battery"',
                 "DATABASE_URL=postgres://admin:hunter2@db/x"]:
        assert "hunter2" not in redact(line), line
