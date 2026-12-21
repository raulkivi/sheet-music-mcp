"""An unreadable image is refused without its path in the message (OMR-11 follow-up)."""

import pytest

from omr_mcp.utils import ProcessingError, check_image_file


def test_unreadable_image_message_holds_no_path(tmp_path):
    corrupt = tmp_path / "private-folder-name" / "page.png"
    corrupt.parent.mkdir()
    corrupt.write_bytes(b"this is not an image")

    with pytest.raises(ProcessingError) as raised:
        check_image_file(str(corrupt))

    message = str(raised.value)
    assert "private-folder-name" not in message
    assert str(tmp_path) not in message
    assert message.startswith("Invalid image file")
