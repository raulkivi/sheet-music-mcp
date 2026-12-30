"""What a server wheel must hold (Q5), checked on the file and, optionally, once installed.

``inspect_wheel`` reads the zip: the package and its server module, the entry point, one built page
per name the UI registry lists for the server (ui/apps.config.mjs), no Rehearsal Studio page (STU-1:
it needs several servers, so no server wheel ships it) and no tests or fixtures.

``smoke_installed`` installs the wheel into a new virtual environment that has no local sources, so
the shared core comes from PyPI, imports ``<package>.server``, starts the server over stdio and
lists its tools and ``ui://`` resources. Standard library only; the second step needs uv and PyPI.
"""

import re
import subprocess
import sys
import tempfile
import textwrap
import zipfile
from pathlib import Path

FORBIDDEN_PAGE = "rehearsal-studio.html"
_UNWANTED = re.compile(r"(^|/)(tests?|fixtures|test_samples)/")


def package_dir(server: str) -> str:
    """``render-mcp`` -> ``render_mcp``."""
    return server.replace("-", "_")


def inspect_wheel(wheel: Path, server: str, pages: list[str]) -> list[str]:
    """Problems with the wheel's contents; empty when it is fit to publish."""
    package = package_dir(server)
    with zipfile.ZipFile(wheel) as archive:
        names = archive.namelist()
        sizes = {info.filename: info.file_size for info in archive.infolist()}
        entry_points = next((archive.read(n).decode("utf-8") for n in names if n.endswith(".dist-info/entry_points.txt")), "")
    problems = []
    for required in (f"{package}/__init__.py", f"{package}/server.py"):
        if required not in names:
            problems.append(f"missing {required}")
    if f"{server} = {package}.server:main" not in entry_points:
        problems.append(f"entry point '{server} = {package}.server:main' is missing")
    shipped = {n for n in names if n.startswith(f"{package}/ui/assets/") and n.endswith(".html")}
    for page in pages:
        path = f"{package}/ui/assets/{page}.html"
        if path not in names:
            problems.append(f"missing UI page {path} (build the UI and run copy-assets before uv build)")
        elif sizes[path] == 0:
            problems.append(f"UI page {path} is empty")
    for extra in sorted(shipped - {f"{package}/ui/assets/{page}.html" for page in pages}):
        problems.append(f"unexpected UI page {extra} (not listed for {server} in ui/apps.config.mjs)")
    problems += [f"must not ship {n}" for n in names if n.endswith(FORBIDDEN_PAGE)]
    problems += [f"must not ship {n}" for n in names if _UNWANTED.search(n)]
    return problems


_LIST = textwrap.dedent(
    """
    import asyncio, json, sys
    from mcp import ClientSession, StdioServerParameters
    from mcp.client.stdio import stdio_client

    async def main(command):
        async with stdio_client(StdioServerParameters(command=command, args=[])) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()
                tools = [t.name for t in (await session.list_tools()).tools]
                resources = [str(r.uri) for r in (await session.list_resources()).resources]
        print(json.dumps({"tools": tools, "resources": resources}))

    asyncio.run(main(sys.argv[1]))
    """
)


# Creating the environment and installing may download packages; a hung step must not run on.
_STEP_TIMEOUT_S = 600


def smoke_installed(wheel: Path, server: str, pages: list[str], extra: list[Path] = ()) -> list[str]:
    """Install into a clean environment and look at what the running server offers.

    ``extra`` wheels (an unpublished core, say) are installed with it; CI passes none.
    """
    import json

    package = package_dir(server)
    # The steps below run in a temp folder, so a path relative to the caller would not be found there.
    wheel = wheel.resolve()
    extra = [path.resolve() for path in extra]
    with tempfile.TemporaryDirectory(prefix="wheel-smoke-") as tmp:
        env = Path(tmp) / "venv"
        scripts = env / ("Scripts" if sys.platform == "win32" else "bin")
        python = scripts / ("python.exe" if sys.platform == "win32" else "python")
        # cwd is the empty temp folder: no pyproject, no uv sources, so the core comes from PyPI.
        for command in (["uv", "venv", "--quiet", str(env)], ["uv", "pip", "install", "--quiet", "--python", str(python), str(wheel), *map(str, extra)]):
            try:
                done = subprocess.run(command, cwd=tmp, capture_output=True, text=True, timeout=_STEP_TIMEOUT_S)
            except subprocess.TimeoutExpired:
                return [f"{' '.join(command[:3])} did not finish within {_STEP_TIMEOUT_S} s"]
            if done.returncode != 0:
                return [f"{' '.join(command[:3])} failed: {done.stderr.strip()[-600:]}"]
        try:
            imported = subprocess.run(
                [str(python), "-I", "-c", f"import {package}.server"], cwd=tmp, capture_output=True, text=True, timeout=120
            )
        except subprocess.TimeoutExpired:
            return [f"import {package}.server did not finish within 120 s"]
        if imported.returncode != 0:
            return [f"import {package}.server failed: {imported.stderr.strip()[-600:]}"]
        try:
            listed = subprocess.run(
                [str(python), "-I", "-c", _LIST, str(scripts / server)], cwd=tmp, capture_output=True, text=True, timeout=120
            )
        except subprocess.TimeoutExpired:
            return ["listing tools over stdio did not finish within 120 s"]
        if listed.returncode != 0:
            return [f"listing tools over stdio failed: {listed.stderr.strip()[-600:]}"]
    found = json.loads(listed.stdout.strip().splitlines()[-1])
    problems = []
    if "list_capabilities" not in found["tools"]:
        problems.append(f"tools {found['tools']} lack list_capabilities")
    ui = [uri for uri in found["resources"] if uri.startswith("ui://")]
    if len(ui) < len(pages):
        problems.append(f"{len(pages)} UI pages are packaged but the server serves {len(ui)} ui:// resources: {ui}")
    return problems
