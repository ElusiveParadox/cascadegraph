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

Open your analysis, choose **Measure**, enter a request path and run the command
shown there in your project folder:

```sh
cascadegraph-measure connect --path /checkout/1 --server https://… --code …
```

The one-time code expires after 30 minutes. Once connected, start tests from the
page. The connection ends when you press Ctrl+C, choose **Disconnect**, after 15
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
4. Builds and starts the services, then runs the tests.
5. Removes the containers, volumes, networks and images it built.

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
- Only service names, call counts, status codes and durations are sent. While
  connected, they are sent after each test without asking again. Source code,
  the request path, headers, bodies and environment values are not sent.
- The connection uses HTTPS (plain HTTP is accepted for `localhost`).

CascadeGraph cannot check that uploaded numbers are genuine, so it shows them as
unverified.

## Develop

```sh
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```
