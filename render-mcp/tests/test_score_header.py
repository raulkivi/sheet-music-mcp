"""Title and creators reach the page header (REN-6).

Verovio prints a score's credits; without credits its header shows the title only, so the
composer was lost. ``score_header.with_header_credits`` adds credits for the title and creators
of a score that has none.
"""

import xml.etree.ElementTree as ET

from render_mcp.score_header import with_header_credits

from .test_server import VALID_MUSICXML


def score(identification: str = "", titles: str = "", credits: str = "") -> str:
    return VALID_MUSICXML.replace(
        "<part-list>", f"{titles}{identification}{credits}<part-list>", 1
    )


def credit_words(text: str) -> dict[str, str]:
    root = ET.fromstring(text.encode("utf-8"))
    return {
        credit.findtext("credit-type"): credit.findtext("credit-words")
        for credit in root.findall("credit")
    }


class TestWithHeaderCredits:
    def test_adds_title_composer_lyricist_and_arranger(self):
        text = score(
            titles="<work><work-title>Work</work-title></work><movement-title>Song</movement-title>",
            identification=(
                '<identification><creator type="composer">Ann Composer</creator>'
                '<creator type="lyricist">Lee Poet</creator>'
                '<creator type="arranger">Ari Arranger</creator></identification>'
            ),
        )
        assert credit_words(with_header_credits(text)) == {
            "title": "Song",
            "composer": "Ann Composer",
            "lyricist": "Lee Poet",
            "arranger": "Ari Arranger",
        }

    def test_work_title_when_there_is_no_movement_title(self):
        text = score(titles="<work><work-title>Work</work-title></work>")
        assert credit_words(with_header_credits(text)) == {"title": "Work"}

    def test_credits_go_before_the_part_list(self):
        text = with_header_credits(score(titles="<movement-title>Song</movement-title>"))
        root = ET.fromstring(text.encode("utf-8"))
        tags = [child.tag for child in root]
        assert tags.index("credit") < tags.index("part-list")

    def test_score_with_credits_is_unchanged(self):
        text = score(
            titles="<movement-title>Song</movement-title>",
            credits="<credit page=\"1\"><credit-words>Own header</credit-words></credit>",
        )
        assert with_header_credits(text) == text

    def test_score_without_title_or_creator_is_unchanged(self):
        assert with_header_credits(VALID_MUSICXML) == VALID_MUSICXML
