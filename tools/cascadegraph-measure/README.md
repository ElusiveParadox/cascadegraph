# cascadegraph-measure

Stress-tests your services and counts how often they really call each other when
one of them fails. It runs on your computer. CascadeGraph's server never runs
your code.

## Requirements

macOS with Docker Desktop. Linux is not tested.

## Install

```sh
brew install elusiveparadox/tap/cascadegraph-measure
```

Nothing is added to your project. Maintainers publish new versions as described
in [packaging/homebrew](../../packaging/homebrew/README.md).

## Use with CascadeGraph

In your project folder, run this with the address of your CascadeGraph site and a
`GET` path that reaches your other services:

```sh
cascadegraph-measure login --server https://… --path /checkout/1
```

The tool asks before starting anything, then shows a 12-character code. Sign in on
the site, choose **Connect computer** and enter the code within 10 minutes. No
source upload is needed: after you connect, the service graph, simulation, security
and report pages are filled from what the tool read on your computer. To compare the counts with a prediction, open an analysis,
choose **Measure** and enter the code there instead.

Only enter a code that your own terminal is showing. Once connected, start tests
from the page. The connection ends when you press Ctrl+C, choose **Disconnect**, after 15
minutes without a test, or after an hour.

| Test | What it does |
|---|---|
| Stress test | Up to 1000 requests, 50 at a time, optionally with one service answering 503 or delayed. Reports throughput, latency percentiles, status codes and calls per request. |
| Retry check | Up to 20 requests with every service healthy, then with each called service failing, optionally also with one delayed. |

## Use without CascadeGraph

```sh
cascadegraph-measure --path /checkout/1
```

Runs the retry check and prints the counts. Nothing is sent.
`cascadegraph-measure --help` lists the other options.

## What it does

1. Reads your Compose file with `docker compose config`.
2. Finds settings like `ORDERS_URL: http://orders:8000` and points each at a
   counting proxy on `127.0.0.1`. Calls made any other way are not counted.
3. Asks before starting anything.
4. With `login`, reads your project for the site's pages, in a container with no
   network and a read-only copy of the folder. This needs to pull a Python image the
   first time.
5. Builds and starts the services, then runs the tests.
6. Removes the containers, volumes, networks and images it built for your services.
   The `cascadegraph-analyzer` image is kept for the next run.

## Safety

- **It is not a sandbox.** Your images are built and run as with
  `docker compose up`: they have network access and can reach services on your
  computer. Use it only on code you trust.
- Every test request really runs. Do not point `--path` at anything that costs
  money or sends messages.
- The web page can choose only the request count, concurrency and which known
  service fails. The path is the one you typed, requests are `GET`, and the tool
  enforces its limits itself.
- Settings that hand a container control of the computer (such as `privileged`,
  host networking, devices or the Docker socket), folders outside the project
  and unrecognised settings are refused.
- Ports are published on `127.0.0.1` only.
- Docker does not inherit your shell variables. Name the ones the Compose file
  needs with `--pass-env NAME`.
- `login` sends two things. Once connected, what was read from your project:
  service names and who calls whom, retry and timeout settings, security findings,
  and the file names, line numbers and function names behind them. After each test,
  without asking again: service names, call counts, status codes and durations.
  Source code, the request path, headers, bodies and environment values are not
  sent.
- Retry code is read in Python and in Istio YAML. Services in other languages still
  appear, with their security findings and the calls named in `_URL` settings, but
  without retry policies, so they cannot be simulated. A `cascadegraph.yaml` file
  can declare the policies.
- The connection uses HTTPS (plain HTTP is accepted for `localhost`).

CascadeGraph cannot check that uploaded numbers or analysis results are genuine,
so it shows them as unverified.

## Develop

```sh
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```
