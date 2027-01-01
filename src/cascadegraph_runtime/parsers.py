"""Conservative AST extraction: unsupported expressions stay unresolved."""

import ast
import re
from collections import Counter

import yaml

from .models import Backoff, Evidence, Policy
from .security import InputError, digest, redact, safe_yaml


def evidence(path: str, text: str, start: int = 1, end: int | None = None) -> Evidence:
    lines = text.splitlines()
    end = end or start
    return Evidence(
        path=path, line_start=start, line_end=end,
        excerpt=redact("\n".join(lines[start - 1:min(end, start + 14)]))[:1800],
        sha256=digest(text),
    )


def ev_node(path: str, text: str, node: ast.AST) -> Evidence:
    return evidence(path, text, node.lineno, node.end_lineno)


def literal(node):
    try:
        return ast.literal_eval(node)
    except (ValueError, TypeError, SyntaxError, MemoryError, RecursionError):
        return None


def duration_ms(value):
    if not isinstance(value, str):
        return None
    match = re.fullmatch(r"(\d+(?:\.\d+)?)(ms|s|m)", value)
    if not match:
        return None
    return float(match[1]) * {"ms": 1, "s": 1000, "m": 60000}[match[2]]


URLLIB3_RETRY = {"urllib3.util.retry.Retry", "urllib3.util.Retry", "urllib3.Retry"}


def policy_id(path: str, node: ast.AST, canonical: str) -> str:
    return digest(f"{path}:{node.lineno}:{canonical}")[:24]


def _namer(tree: ast.AST):
    """Resolve names and attributes to the imported dotted path."""
    imports = {}
    for n in ast.walk(tree):
        if isinstance(n, ast.ImportFrom):
            for alias in n.names:
                imports[alias.asname or alias.name] = f"{n.module}.{alias.name}"
        elif isinstance(n, ast.Import):
            for alias in n.names:
                imports[alias.asname or alias.name.split(".")[0]] = alias.name if alias.asname else alias.name.split(".")[0]

    def name(n):
        if isinstance(n, ast.Name):
            return imports.get(n.id, n.id)
        if isinstance(n, ast.Attribute):
            return name(n.value) + "." + n.attr
        return ""

    return name


def client_calls(path: str, text: str, variable: str, url: str) -> list[tuple[int, int, list[str]]]:
    """HTTP client calls to the address held in environment ``variable``.

    Each result is (first line, last line, ids of the retry policies that visibly
    wrap the call, outermost first). The list of ids is empty when there is no
    such policy or the wrapping cannot be told from this file.
    """
    tree = ast.parse(text)
    name = _namer(tree)
    nodes = list(ast.walk(tree))
    parents = {child: parent for parent in nodes for child in ast.iter_child_nodes(parent)}
    functions = (ast.FunctionDef, ast.AsyncFunctionDef)
    # Only names bound exactly once are followed; anything reassigned is ambiguous.
    stores = Counter(n.id for n in nodes if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store))
    stores.update(n.arg for n in nodes if isinstance(n, ast.arg))
    assigned = {}
    for n in nodes:
        if isinstance(n, (ast.Assign, ast.AnnAssign)) and n.value is not None:
            for target in n.targets if isinstance(n, ast.Assign) else [n.target]:
                if isinstance(target, ast.Name) and stores[target.id] == 1:
                    assigned[target.id] = n.value

    def from_variable(n, seen=frozenset()):
        """Whether the expression starts with the configured address."""
        if isinstance(n, ast.JoinedStr) and n.values and isinstance(n.values[0], ast.FormattedValue):
            return from_variable(n.values[0].value, seen)
        if isinstance(n, ast.BinOp) and isinstance(n.op, ast.Add):
            return from_variable(n.left, seen)
        if isinstance(n, ast.Name):
            return n.id in assigned and n.id not in seen and from_variable(assigned[n.id], seen | {n.id})
        if isinstance(n, ast.Subscript):
            return name(n.value) == "os.environ" and literal(n.slice) == variable
        if isinstance(n, ast.Call):
            if isinstance(n.func, ast.Attribute) and n.func.attr == "rstrip":
                return from_variable(n.func.value, seen)
            return name(n.func) in {"os.getenv", "os.environ.get"} and bool(n.args) and literal(n.args[0]) == variable
        return False

    def is_client(receiver, call):
        if name(receiver) in {"requests", "httpx"}:
            return True
        if not isinstance(receiver, ast.Name):
            return False
        made = assigned.get(receiver.id)
        node = call
        while node := parents.get(node):
            if isinstance(node, (ast.With, ast.AsyncWith)):
                for item in node.items:
                    if isinstance(item.optional_vars, ast.Name) and item.optional_vars.id == receiver.id:
                        made = item.context_expr
        return isinstance(made, ast.Call) and name(made.func) in {"requests.Session", "httpx.Client", "httpx.AsyncClient"}

    def is_retry(decorator):
        return name(decorator.func if isinstance(decorator, ast.Call) else decorator) == "tenacity.retry"

    def adapter_policy(call):
        """The urllib3 policy of a session adapter mounted for this address."""
        receiver = call.func.value
        if not isinstance(receiver, ast.Name) or call.func.attr != "get":
            return None
        mounts = []
        for n in nodes:
            if (isinstance(n, ast.Call) and isinstance(n.func, ast.Attribute) and n.func.attr == "mount"
                    and isinstance(n.func.value, ast.Name) and n.func.value.id == receiver.id and len(n.args) == 2):
                prefix = literal(n.args[0])
                if isinstance(prefix, str) and url.startswith(prefix):
                    mounts.append((len(prefix), n.args[1]))
        if not mounts:
            return None
        adapter = max(mounts, key=lambda m: m[0])[1]
        if isinstance(adapter, ast.Name):
            adapter = assigned.get(adapter.id)
        if not isinstance(adapter, ast.Call):
            return None
        for kw in adapter.keywords:
            if kw.arg == "max_retries":
                value = assigned.get(kw.value.id) if isinstance(kw.value, ast.Name) else kw.value
                if isinstance(value, ast.Call) and name(value.func) in URLLIB3_RETRY:
                    return policy_id(path, value, name(value.func))
        return None

    def wrappers(call):
        found, enclosing, looped = [], [], False
        node = call
        while node := parents.get(node):
            if isinstance(node, functions):
                enclosing.append(node)
            looped = looped or isinstance(node, (ast.For, ast.AsyncFor, ast.While))
        if looped:
            return []  # the loop may itself retry
        for function in reversed(enclosing):
            for decorator in function.decorator_list:
                if is_retry(decorator):
                    if not isinstance(decorator, ast.Call):
                        return []  # bare @retry is not extracted as a policy
                    found.append(policy_id(path, decorator, "tenacity.retry"))
        inner = {f.name for f in enclosing}
        for other in nodes:
            if isinstance(other, functions) and other not in enclosing and any(map(is_retry, other.decorator_list)):
                if any(isinstance(n, ast.Name) and n.id in inner for n in ast.walk(other)):
                    return []  # an outer retry reaches this call indirectly
        adapter = adapter_policy(call)
        return found + [adapter] if adapter else found

    sites = []
    for call in nodes:
        if not isinstance(call, ast.Call) or not isinstance(call.func, ast.Attribute):
            continue
        method = call.func.attr
        if method not in {"get", "post", "put", "patch", "delete", "head", "request"}:
            continue
        direct = (method in {"get", "post", "request"} and call.args and isinstance(call.args[0], ast.Subscript)
                  and from_variable(call.args[0]))
        position = 1 if method == "request" else 0
        target = next((kw.value for kw in call.keywords if kw.arg == "url"),
                      call.args[position] if len(call.args) > position else None)
        if direct or (target is not None and from_variable(target) and is_client(call.func.value, call)):
            sites.append((call.lineno, call.end_lineno, wrappers(call)))
    return sorted(sites)


def python_policies(path: str, text: str) -> list[Policy]:
    try:
        tree = ast.parse(text)
    except (SyntaxError, RecursionError) as exc:
        raise InputError(f"Invalid or too deeply nested Python: {path}") from exc
    name = _namer(tree)

    parents = {child: parent for parent in ast.walk(tree) for child in ast.iter_child_nodes(parent)}
    policies = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        canonical = name(node.func)
        framework = (
            "tenacity" if canonical == "tenacity.retry"
            else "urllib3" if canonical in URLLIB3_RETRY
            else None
        )
        if not framework:
            continue
        owner = parents.get(node)
        symbol = owner.name if isinstance(owner, (ast.FunctionDef, ast.AsyncFunctionDef)) else ""
        if isinstance(owner, ast.Assign) and isinstance(owner.targets[0], ast.Name):
            symbol = owner.targets[0].id
        p = Policy(
            id=policy_id(path, node, canonical),
            framework=framework, symbol=symbol or f"line_{node.lineno}",
            source_semantics="total_attempts" if framework == "tenacity" else "retries_after_initial",
            evidence=[ev_node(path, text, node)],
        )
        args = {kw.arg: kw.value for kw in node.keywords if kw.arg}
        if framework == "urllib3":
            raw = literal(args.get("total")) if "total" in args else (literal(node.args[0]) if node.args else None)
            # Explicit False disables retries. None means unbounded by this category.
            if raw is False:
                raw = 0
            if type(raw) is int and 0 <= raw <= 100:
                p.source_value, p.max_total_attempts = raw, raw + 1
            else:
                p.unresolved.append("Retry total is missing, unbounded or dynamic")
            for cat in ("connect", "read", "status", "other", "redirect"):
                if cat in args:
                    value = literal(args[cat])
                    if value is False:
                        value = 0
                    if type(value) is int and value >= 0:
                        p.category_limits[cat] = value
                    else:
                        p.unresolved.append(f"{cat} retry budget is unbounded or dynamic")
            statuses = literal(args.get("status_forcelist")) if "status_forcelist" in args else []
            if isinstance(statuses, (list, tuple, set)) and all(type(s) is int for s in statuses):
                p.retry_on = [str(s) for s in sorted(statuses)] + ["connect", "timeout"]
            else:
                p.unresolved.append("status_forcelist is dynamic")
            if "allowed_methods" in args:
                methods = literal(args["allowed_methods"])
                if methods is None and isinstance(args["allowed_methods"], ast.Constant):
                    p.allowed_methods = None
                elif isinstance(methods, (list, tuple, set)) and all(isinstance(m, str) for m in methods):
                    p.allowed_methods = sorted(methods)
                else:
                    p.unresolved.append("allowed_methods is dynamic")
            else:
                p.allowed_methods = ["DELETE", "GET", "HEAD", "OPTIONS", "PUT", "TRACE"]
            factor = literal(args["backoff_factor"]) if "backoff_factor" in args else 0
            jitter = literal(args["backoff_jitter"]) if "backoff_jitter" in args else 0
            if type(factor) in (int, float) and factor >= 0 and type(jitter) in (int, float) and jitter >= 0:
                p.backoff = Backoff(kind="exponential" if factor else "none", delay_ms=factor * 1000, cap_ms=120000, jitter_ms=jitter * 1000)
            else:
                p.unresolved.append("backoff is dynamic")
            if any(k in args for k in ("respect_retry_after_header", "backoff_max")):
                p.unresolved.append("Retry-After/backoff_max overrides require explicit review")
        else:
            stop = args.get("stop")
            if isinstance(stop, ast.Call) and name(stop.func) == "tenacity.stop_after_attempt" and stop.args:
                raw = literal(stop.args[0])
                if type(raw) is int and 1 <= raw <= 100:
                    p.source_value = p.max_total_attempts = raw
                else:
                    p.unresolved.append("Attempt limit is dynamic or outside supported bounds")
            else:
                p.unresolved.append("Missing or unsupported Tenacity stop policy")
            wait = args.get("wait")
            if wait is None:
                p.backoff = Backoff(kind="none", delay_ms=0)
            elif isinstance(wait, ast.Call):
                wa = {k.arg: literal(k.value) for k in wait.keywords}
                first = literal(wait.args[0]) if wait.args else wa.get("multiplier", 1)
                kind = name(wait.func)
                if kind == "tenacity.wait_fixed" and type(first) in (int, float) and first >= 0:
                    p.backoff = Backoff(kind="fixed", delay_ms=first * 1000)
                elif kind in {"tenacity.wait_exponential", "tenacity.wait_random_exponential"} and type(first) in (int, float) and first >= 0 and all(type(v) in (int, float) for v in wa.values()):
                    if wa.get("min", 0) != 0 or wa.get("exp_base", 2) != 2 or kind.endswith("random_exponential"):
                        p.unresolved.append("Tenacity minimum/base/full-jitter wait needs review")
                    else:
                        p.backoff = Backoff(kind="exponential", delay_ms=first * 1000, cap_ms=wa.get("max", 1e6) * 1000)
                else:
                    p.unresolved.append("Unsupported Tenacity wait policy")
            else:
                p.unresolved.append("Dynamic Tenacity wait policy")
            retry = args.get("retry")
            if retry is None:
                p.retry_on = ["exception", "timeout", "connect", "5xx"]
            elif isinstance(retry, ast.Call) and name(retry.func) == "tenacity.retry_if_exception_type" and retry.args:
                expr = ast.unparse(retry.args[0])
                if any(x in expr for x in ("Exception", "HTTPError", "HTTPStatusError")):
                    p.retry_on = ["exception", "timeout", "connect", "5xx"]
                elif "Timeout" in expr:
                    p.retry_on = ["timeout"]
                elif "Connection" in expr or "Connect" in expr:
                    p.retry_on = ["connect"]
                else:
                    p.unresolved.append("Retry exception condition is unsupported")
            else:
                p.unresolved.append("Unsupported Tenacity retry predicate")
        # Only an unambiguous supported client call in the containing function
        # (or Retry module) can supply the request timeout.
        scope = owner if isinstance(owner, (ast.FunctionDef, ast.AsyncFunctionDef)) else tree
        timeouts = [
            (literal(kw.value), call)
            for call in ast.walk(scope) if isinstance(call, ast.Call)
            and isinstance(call.func, ast.Attribute) and call.func.attr in {"get", "request", "post"}
            for kw in call.keywords if kw.arg == "timeout"
        ]
        if len(timeouts) == 1:
            timeout, call = timeouts[0]
            if type(timeout) in (int, float) and timeout > 0:
                p.per_attempt_timeout_ms = timeout * 1000
                p.evidence.append(ev_node(path, text, call))
            else:
                p.unresolved.append("Client timeout is dynamic or has unsupported connect/read tuple semantics")
        p.resolution_status = "partially_resolved" if p.unresolved else "resolved"
        policies.append(p)
    return policies


def istio_policies(path: str, text: str) -> list[Policy]:
    data = safe_yaml(text)
    if not isinstance(data, dict) or data.get("kind") != "VirtualService":
        return []
    policies = []
    for index, route in enumerate(data.get("spec", {}).get("http", [])):
        if not isinstance(route, dict) or "retries" not in route:
            continue
        r = route["retries"]
        if not isinstance(r, dict):
            raise InputError(f"Invalid Istio retries in {path}")
        raw = r.get("attempts")
        total = raw + 1 if type(raw) is int and 0 <= raw <= 100 else None
        condition = str(r.get("retryOn", ""))
        tokens = [x.strip() for x in condition.split(",") if x.strip()]
        retry_on = [("timeout" if x in {"reset", "cancelled"} else "connect" if x == "connect-failure" else x) for x in tokens]
        unresolved = [] if total is not None else ["Unknown Istio attempt count"]
        if not tokens:
            unresolved.append("Implicit Istio retry conditions are not modeled")
        timeout, deadline = duration_ms(r.get("perTryTimeout")), duration_ms(route.get("timeout"))
        if "perTryTimeout" in r and timeout is None:
            unresolved.append("Unsupported perTryTimeout")
        if "timeout" in route and deadline is None:
            unresolved.append("Unsupported route timeout")
        # Istio default backoff is runtime/version dependent: do not invent it.
        unresolved.append("Istio proxy backoff is not statically configured; supply a confirmed policy before binding")
        line = next((i + 1 for i, source_line in enumerate(text.splitlines()) if "attempts:" in source_line), 1)
        policies.append(Policy(
            id=digest(f"{path}:istio:{index}")[:24], framework="istio", symbol=f"route_{index}",
            source_semantics="istio_retry_count", source_value=raw if type(raw) is int else None,
            max_total_attempts=total, retry_on=retry_on, per_attempt_timeout_ms=timeout,
            overall_deadline_ms=deadline, evidence=[evidence(path, text, line, min(line + 4, len(text.splitlines())))],
            extraction_method="yaml", resolution_status="partially_resolved", unresolved=unresolved,
        ))
    return policies


def yaml_service_evidence(path: str, text: str, service: str, shown: str | None = None) -> Evidence:
    """Locate a service in the submitted text; excerpt from ``shown`` when secrets are hidden there."""
    node = yaml.compose(text, Loader=yaml.SafeLoader)
    if isinstance(node, yaml.MappingNode):
        for key, value in node.value:
            if key.value == "services" and isinstance(value, yaml.MappingNode):
                for sk, sv in value.value:
                    if sk.value == service:
                        found = evidence(path, shown or text, sk.start_mark.line + 1, sv.end_mark.line)
                        return found.model_copy(update={"sha256": digest(text)})
    return evidence(path, shown or text).model_copy(update={"sha256": digest(text)})
