"""OMR-14: capabilities report the real oemer status; the staff warning counts staves, not parts;
job warnings keep ``part`` and the page of a low-resolution note."""

from __future__ import annotations

import asyncio
import builtins
import json

from omr_mcp.recognition_metadata import public_recognition_warnings
from omr_mcp.recognition_warnings import build_warnings
from omr_mcp.server import call_tool

GRAND_STAFF = (
    "<score-partwise><part id='P1'><measure number='1'><attributes><divisions>1</divisions>"
    "<staves>2</staves></attributes><note><rest/><duration>4</duration><staff>1</staff></note>"
    "<backup><duration>4</duration></backup><note><rest/><duration>4</duration><staff>2</staff></note>"
    "</measure></part></score-partwise>"
)


def test_capabilities_report_a_failing_oemer_import(monkeypatch):
    real_import = builtins.__import__

    def failing(name, *args, **kwargs):
        if name == "oemer" or name.startswith("oemer."):
            raise ImportError("oemer is broken")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", failing)

    payload = json.loads(asyncio.run(call_tool("list_capabilities", {}))[0].text)

    assert payload["engines"]["oemer"]["status"] != "ok"


def test_capabilities_report_oemer_ok_when_it_imports():
    payload = json.loads(asyncio.run(call_tool("list_capabilities", {}))[0].text)

    assert payload["engines"]["oemer"]["status"] == "ok"


def test_a_one_part_grand_staff_has_no_staff_count_warning():
    warnings = build_warnings(GRAND_STAFF, parts=1, staves_per_system=2)

    assert "PARTS_FEWER_THAN_STAVES" not in [w["code"] for w in warnings]


def test_a_flattened_score_still_warns():
    one_staff = GRAND_STAFF.replace("<staves>2</staves>", "")
    warnings = build_warnings(one_staff, parts=1, staves_per_system=4)

    assert "PARTS_FEWER_THAN_STAVES" in [w["code"] for w in warnings]


def test_job_warnings_keep_the_part_of_an_empty_measure():
    published = public_recognition_warnings(
        [{"code": "EMPTY_MEASURE", "severity": "warning", "message": "Measure 3 has no notes or rests",
          "measure": 3, "part": "P2"}]
    )

    assert published == [{"code": "EMPTY_MEASURE", "severity": "warning",
                          "message": "Measure 3 has no notes or rests.", "measure": 3, "part": "P2"}]


def test_job_warnings_keep_the_page_of_a_low_resolution_note():
    published = public_recognition_warnings(
        [{"code": "LOW_RESOLUTION", "severity": "warning", "message": "Page 2: low resolution; recognition may fail"}]
    )

    assert published[0]["message"] == "Page 2: low resolution; recognition may fail"


def test_job_warnings_still_drop_unknown_text_and_bad_parts():
    published = public_recognition_warnings(
        [{"code": "LOW_RESOLUTION", "severity": "warning", "message": "Page 2 (/home/x/p.png): low"},
         {"code": "EMPTY_MEASURE", "severity": "warning", "message": "x", "measure": 1, "part": "../etc"}]
    )

    assert "/home" not in json.dumps(published)
    assert "part" not in published[1]
