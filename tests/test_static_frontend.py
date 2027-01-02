from fastapi import FastAPI
from fastapi.testclient import TestClient

from cascadegraph_runtime.app import serve_frontend


def client(tmp_path):
    (tmp_path / "dist" / "assets").mkdir(parents=True)
    (tmp_path / "dist" / "index.html").write_text("<title>shell</title>")
    (tmp_path / "dist" / "assets" / "app.js").write_text("console.log(1)")
    (tmp_path / "secret.txt").write_text("outside")
    application = FastAPI()
    serve_frontend(application, str(tmp_path / "dist"))
    return TestClient(application)


def test_files_and_client_routes_are_served(tmp_path):
    with client(tmp_path) as web:
        assert web.get("/assets/app.js").text == "console.log(1)"
        for route in ("/", "/analyses/abc", "/settings/ai"):
            assert web.get(route).text == "<title>shell</title>"


def test_unknown_api_and_missing_assets_are_not_the_shell(tmp_path):
    with client(tmp_path) as web:
        assert web.get("/api/unknown").status_code == 404
        assert web.get("/assets/missing.js").status_code == 404


def test_paths_cannot_leave_the_frontend_directory(tmp_path):
    with client(tmp_path) as web:
        for route in ("/%2e%2e/secret.txt", "/..%2fsecret.txt", "/assets/%2e%2e/%2e%2e/secret.txt"):
            assert "outside" not in web.get(route).text


def test_only_built_assets_are_compressed(tmp_path):
    with client(tmp_path) as web:
        script = "console.log(1);" * 100
        (tmp_path / "dist" / "assets" / "big.js").write_text(script)
        (tmp_path / "dist" / "index.html").write_text("<title>shell</title>" * 100)
        gzip = {"Accept-Encoding": "gzip"}
        asset = web.get("/assets/big.js", headers=gzip)
        assert asset.headers["content-encoding"] == "gzip" and asset.text == script
        assert "content-encoding" not in web.get("/", headers=gzip).headers
