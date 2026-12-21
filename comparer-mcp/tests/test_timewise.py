"""P3: score-timewise MusicXML is rejected up front with a clear message, not a parser error."""

import pytest

from comparer_mcp.engine import ProcessingError, compare
from comparer_mcp.server import call_tool_result

from .xmlbuild import bar, part, score

PARTWISE = score(part("P1", "Soprano", bar("1", "C4", "D4", "E4", "F4", time="4/4")))
TIMEWISE = (
    '<?xml version="1.0" encoding="UTF-8"?><score-timewise version="4.0"><part-list>'
    '<score-part id="P1"><part-name>Soprano</part-name></score-part></part-list>'
    '<measure number="1"><part id="P1"><attributes><divisions>1</divisions></attributes>'
    "<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>"
    "</part></measure></score-timewise>"
)


class TestTimewise:
    @pytest.mark.parametrize("pair", [(TIMEWISE, PARTWISE), (PARTWISE, TIMEWISE)])
    def test_is_unsupported_format_naming_score_timewise(self, pair):
        with pytest.raises(ProcessingError) as raised:
            compare(*pair)

        assert raised.value.error_code == "UNSUPPORTED_FORMAT"
        assert "score-timewise" in str(raised.value)
        assert "score-partwise" in str(raised.value.hint)

    async def test_the_tool_returns_the_error(self):
        result = await call_tool_result("compare_scores", {"reference_xml": TIMEWISE, "target_xml": PARTWISE})

        assert result.is_error
        assert "UNSUPPORTED_FORMAT" in result.content[0].text
