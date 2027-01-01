# One image serving both the React workbench and the Python API.
FROM node:24-slim AS web
WORKDIR /app
RUN npm install --global pnpm@10.26.1
COPY . .
RUN pnpm install --frozen-lockfile --filter "@workspace/cascadegraph..."
# Public by design. Turns on sign-in in the frontend; leave unset for local use without accounts.
ARG VITE_CLERK_PUBLISHABLE_KEY
ENV VITE_CLERK_PUBLISHABLE_KEY=$VITE_CLERK_PUBLISHABLE_KEY
RUN PORT=8080 BASE_PATH=/ pnpm --filter @workspace/cascadegraph run build

FROM python:3.13-slim
WORKDIR /app
RUN pip install --no-cache-dir uv==0.13.4
COPY pyproject.toml uv.lock README.md ./
COPY src ./src
COPY schema ./schema
COPY sample-app ./sample-app
COPY validation ./validation
RUN uv sync --frozen --no-dev
COPY --from=web /app/artifacts/cascadegraph/dist/public ./web
RUN useradd --system --no-create-home cascadegraph
USER cascadegraph
ENV CASCADEGRAPH_STATIC_DIR=/app/web PORT=8080 PYTHONUNBUFFERED=1 PATH=/app/.venv/bin:$PATH
EXPOSE 8080
CMD ["sh", "-c", "python -m cascadegraph_runtime.setup_database && exec python -m cascadegraph_runtime"]
