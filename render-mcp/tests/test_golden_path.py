"""Golden path (Q3): real Verovio and cairosvg on committed fixtures, in the default run.

No mock. The SVG that comes back is counted against the notes in the source MusicXML, and one
changed accidental has to show up as exactly one more printed accidental, so a renderer that drops
or invents music fails here. Runs next to ``test_real_output.py`` (integration: PDF text, pixels).
"""

import re
from pathlib import Path
from xml.etree import ElementTree

import pypdf
import pytest
from PIL import Image

from render_mcp.engine import render_to_image, render_to_pdf

FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"
NAMES = sorted(path.name for path in FIXTURES.glob("satb*.musicxml"))


def _text(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


def _sounding_notes(musicxml: str) -> int:
    root = ElementTree.fromstring(musicxml.encode("utf-8"))
    return sum(1 for n in root.iter("note") if n.find("rest") is None and n.find("grace") is None)


def _svg(tmp_path: Path, musicxml: str) -> str:
    out = tmp_path / f"page-{len(list(tmp_path.glob('*.svg')))}.svg"  # an existing output is refused
    result = render_to_image(musicxml, 1, "svg", 72, str(out))
    assert result["total_pages"] == 1
    return out.read_text(encoding="utf-8")


def test_the_corpus_is_there():
    assert len(NAMES) == 12


@pytest.mark.parametrize("name", NAMES)
def test_every_note_of_the_score_is_drawn_once(tmp_path, name):
    musicxml = _text(name)
    drawn = len(re.findall(r'class="note"', _svg(tmp_path, musicxml)))
    assert drawn == _sounding_notes(musicxml)


def test_one_changed_accidental_is_one_more_printed_accidental(tmp_path):
    plain = _text("satb01_c_major_44.musicxml")
    sharpened = plain.replace("<step>C</step>", "<step>C</step><alter>1</alter>", 1)
    assert sharpened != plain

    before = len(re.findall(r'class="accid"', _svg(tmp_path, plain)))
    after = len(re.findall(r'class="accid"', _svg(tmp_path, sharpened)))

    assert (before, after) == (0, 1)


def test_the_pdf_has_a_page_carrying_the_title(tmp_path):
    out = tmp_path / "score.pdf"
    render_to_pdf(_text("satb01_c_major_44.musicxml"), str(out))

    reader = pypdf.PdfReader(out)
    assert len(reader.pages) == 1
    assert "Fixture 01 C major" in reader.pages[0].extract_text()


def test_the_png_has_ink_on_a_white_page(tmp_path):
    out = tmp_path / "page.png"
    render_to_image(_text("satb01_c_major_44.musicxml"), 1, "png", 72, str(out))

    pixels = Image.open(out).convert("L")
    dark = sum(1 for value in pixels.tobytes() if value < 128)
    assert dark > 500
    assert pixels.getpixel((0, 0)) == 255
