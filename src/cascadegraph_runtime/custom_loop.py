"""Finds the one supported hand-written retry loop and checks a model's reading of it.

Kept apart from `ai` so that source analysis runs without a model SDK installed,
as it does on a user's computer."""

import ast

from .ai_connection import ProviderRequestError
from .models import Backoff, Policy
from .parsers import ev_node
from .security import InputError, digest, redact


def _default_provider():
    from .ai import OpenAIProvider

    return OpenAIProvider()


async def extract_custom_loop(path: str, text: str, enabled: bool, provider=None) -> Policy | None:
    tree = ast.parse(text)
    function = next((n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == "custom_retry_request"), None)
    if function is None:
        return None
    p = Policy(
        id=digest(f"{path}:custom_retry_request")[:24], framework="custom_loop",
        symbol=function.name, source_semantics="total_attempts", extraction_method="ai",
        confidence="unverified", evidence=[ev_node(path, text, function)],
    )
    if not enabled:
        p.unresolved = ["AI extraction was not enabled; this custom loop remains unknown"]
        return p
    source = "\n".join(f"{i + 1}: {line}" for i, line in enumerate(text.splitlines())
                       if function.lineno <= i + 1 <= function.end_lineno)
    if len(source) > 12000:
        p.unresolved = ["Custom loop exceeds the AI context limit"]
        return p
    try:
        proposal = await (provider or _default_provider()).extract(redact(source))
        loop = next(n for n in ast.walk(function) if isinstance(n, ast.For))
        if not (
            isinstance(loop.iter, ast.Call) and isinstance(loop.iter.func, ast.Name)
            and loop.iter.func.id == "range" and len(loop.iter.args) == 1
            and isinstance(loop.iter.args[0], ast.Constant)
            and type(loop.iter.args[0].value) is int
            and loop.iter.args[0].value == proposal.max_total_attempts
        ):
            raise InputError("AI attempt count is not supported by the source loop")
        sleep = next(n for n in ast.walk(function) if isinstance(n, ast.Call)
                     and isinstance(n.func, ast.Attribute) and n.func.attr == "sleep")
        # Supported demonstration: time.sleep(base * (2 ** attempt)).
        expr = sleep.args[0]
        if not (
            isinstance(expr, ast.BinOp) and isinstance(expr.op, ast.Mult)
            and isinstance(expr.left, ast.Constant) and type(expr.left.value) in (int, float)
            and expr.left.value * 1000 == proposal.base_delay_ms
            and isinstance(expr.right, ast.BinOp) and isinstance(expr.right.op, ast.Pow)
            and isinstance(expr.right.left, ast.Constant) and expr.right.left.value == 2
            and isinstance(expr.right.right, ast.Name) and isinstance(loop.target, ast.Name)
            and expr.right.right.id == loop.target.id
        ):
            raise InputError("AI delay is not supported by the source expression")
        handlers = [n for n in ast.walk(function) if isinstance(n, ast.ExceptHandler)]
        if not any(isinstance(n.type, ast.Attribute) and n.type.attr == "RequestException" for n in handlers):
            raise InputError("Unsupported custom-loop exception condition")
        expected = {"exception", "timeout", "connect", "5xx"}
        if set(proposal.retry_on) != expected:
            raise InputError("AI retry conditions do not match the supported exception handler")
        if not all(function.lineno <= n <= function.end_lineno for n in proposal.evidence_lines):
            raise InputError("AI cited lines outside the source function")
        required_lines = {loop.lineno, sleep.lineno, handlers[0].lineno}
        if not required_lines.issubset(set(proposal.evidence_lines)):
            raise InputError("AI evidence must cite the loop, sleep and exception handler")
        p.source_value = p.max_total_attempts = proposal.max_total_attempts
        p.retry_on = sorted(expected)
        p.backoff = Backoff(kind="exponential", delay_ms=proposal.base_delay_ms)
        p.confidence = "source_checked"
        p.resolution_status = "resolved"
    except ProviderRequestError as exc:
        p.unresolved = [str(exc)]
    except Exception:
        # Provider responses, raw source and tokens are deliberately absent.
        p.unresolved = ["AI extraction failed or source-evidence validation rejected its output"]
    return p
