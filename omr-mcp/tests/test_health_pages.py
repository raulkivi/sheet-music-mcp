"""Without the built pages health_check says so, and startup logs it once (UIP-9)."""

import inspect
import logging

import omr_mcp.server as server


async def _report():
    result = await server.call_tool_result("health_check", {})
    assert not result.is_error
    return result.structured_content


async def test_a_source_install_reports_its_pages_as_not_built():
    report = await _report()
    rows = {check["name"]: check for check in report["checks"]}

    assert rows["UI pages"]["status"] == "warn"
    assert "Recognition Review" in rows["UI pages"]["hint"]
    assert "npm run copy-assets" in rows["UI pages"]["fix_snippet"]
    assert report["status"] in ("degraded", "not_ready")


async def test_a_wheel_with_its_pages_adds_no_row(packaged_ui):
    report = await _report()

    assert "UI pages" not in [check["name"] for check in report["checks"]]


def test_startup_logs_the_missing_pages_once(caplog):
    with caplog.at_level(logging.WARNING):
        server.ui_registry.log_missing(server.logger)

    messages = [r.getMessage() for r in caplog.records if "UI pages not built" in r.getMessage()]
    assert len(messages) == 1
    assert "Recognition Review" in messages[0]


def test_main_logs_them_at_startup():
    assert "ui_registry.log_missing(logger)" in inspect.getsource(server.main)
