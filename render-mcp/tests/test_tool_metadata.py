"""Tool titles, annotation presets and server instructions (docs/conventions.md: Tool
Annotations and Titles, Server Instructions)."""

import asyncio

import pytest
from mcp import Client
from sheet_music_mcp_core.annotations import READ_ONLY, WRITES_FILE

from render_mcp.server import app, list_tools

EXPECTED = {
    "render_to_pdf": ("Render score to PDF", WRITES_FILE),
    "render_to_image": ("Render score page to image", WRITES_FILE),
    "list_capabilities": ("Render capabilities", READ_ONLY),
    "health_check": ("Render health check", READ_ONLY),
    "describe_score": ("Describe score", READ_ONLY),
    "render_page_svg": ("Render score page as SVG", READ_ONLY),
    "get_pdf": ("Render score PDF for download", WRITES_FILE),
    "read_pdf_chunk": ("Read PDF chunk", READ_ONLY),
    "get_score_xml": ("Score of a render", READ_ONLY),
}

# Phrases the instructions must contain: the routing knowledge the model needs up front.
INSTRUCTION_PHRASES = ('render_to_pdf', 'render_to_image', 'musicxml_path', 'describe_score')


def _tools():
    return {tool.name: tool for tool in asyncio.run(list_tools())}


def test_every_tool_has_an_expected_entry():
    assert set(_tools()) == set(EXPECTED)


@pytest.mark.parametrize("name", sorted(EXPECTED))
def test_title(name):
    assert _tools()[name].title == EXPECTED[name][0]


@pytest.mark.parametrize("name", sorted(EXPECTED))
def test_annotation_preset(name):
    annotations = _tools()[name].annotations

    assert annotations is not None
    assert annotations.model_dump(exclude_none=True) == dict(EXPECTED[name][1])


def test_instructions_reach_the_client():
    async def _go():
        async with Client(app) as client:
            return client.instructions

    instructions = asyncio.run(_go())

    assert instructions
    for phrase in INSTRUCTION_PHRASES:
        assert phrase in instructions
