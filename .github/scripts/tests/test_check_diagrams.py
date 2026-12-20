"""Unit tests for check_diagrams.py. Run: python -m unittest discover -s .github/scripts/tests"""
import pathlib
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

import check_diagrams as cd  # noqa: E402


def fence(info, *lines):
    return "\n".join([f"```{info}", *lines, "```"])


class FindAsciiDiagramsTest(unittest.TestCase):
    def test_box_drawing_in_plain_block_is_reported_at_its_fence_line(self):
        text = "# Title\n\n" + fence("", "┌────┐", "│ a  │", "└────┘")
        self.assertEqual(cd.find_ascii_diagrams(text), [3])

    def test_arrow_diagram_is_reported(self):
        self.assertEqual(cd.find_ascii_diagrams(fence("", "a ──► b")), [1])

    def test_ascii_arrow_with_dashes_is_reported(self):
        self.assertEqual(cd.find_ascii_diagrams(fence("text", "a ──> b")), [1])

    def test_directory_tree_is_allowed(self):
        text = fence("", "pkg/", "├── a.py", "│   └── b.py", "└── c.py")
        self.assertEqual(cd.find_ascii_diagrams(text), [])

    def test_call_trace_is_allowed(self):
        text = fence("", 'call_tool("x", {})', "  │", "  ├─ load → text", "  └─ return {}")
        self.assertEqual(cd.find_ascii_diagrams(text), [])

    def test_mermaid_block_is_not_reported(self):
        self.assertEqual(cd.find_ascii_diagrams(fence("mermaid", "%% ┌ in a comment", "flowchart LR")), [])

    def test_prose_outside_blocks_is_not_reported(self):
        self.assertEqual(cd.find_ascii_diagrams("A ──► B in a sentence.\n"), [])

    def test_longer_outer_fence_hides_inner_fences(self):
        text = "\n".join(["````markdown", "```", "plain text", "```", "┌─┐", "````"])
        # The inner ``` lines do not close the four-backtick block, so the
        # diagram belongs to the block that opens on line 1, not one opening on line 4.
        self.assertEqual(cd.find_ascii_diagrams(text), [1])

    def test_tilde_fences_are_recognized(self):
        self.assertEqual(cd.find_ascii_diagrams("~~~\n┌─┐\n~~~\n"), [1])

    def test_unclosed_fence_runs_to_end_of_file(self):
        self.assertEqual(cd.find_ascii_diagrams("```\n┌─┐\n"), [1])


class MermaidBlocksTest(unittest.TestCase):
    def test_returns_line_and_source_of_each_block(self):
        text = "intro\n" + fence("mermaid", "flowchart LR", "  a --> b") + "\n" + fence("python", "x = 1")
        self.assertEqual(cd.mermaid_blocks(text), [(2, "flowchart LR\n  a --> b")])

    def test_mermaid_inside_a_longer_fence_is_an_example_not_a_block(self):
        text = "\n".join(["````markdown", "```mermaid", "flowchart LR", "```", "````"])
        self.assertEqual(cd.mermaid_blocks(text), [])


class CheckFilesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, name, text):
        path = self.root / name
        path.write_text(text, encoding="utf-8")
        return path

    def test_clean_files_pass_and_every_block_is_rendered(self):
        rendered = []
        good = self.write("a.md", fence("mermaid", "flowchart LR"))

        def render(source):
            rendered.append(source)
            return None

        problems = cd.check_files([good], render)
        self.assertEqual(problems, [])
        self.assertEqual(rendered, ["flowchart LR"])

    def test_ascii_diagram_and_render_error_are_both_reported(self):
        bad = self.write("b.md", fence("", "┌─┐") + "\n" + fence("mermaid", "flowchart LR", "  a -->|f()| b"))
        problems = cd.check_files([bad], lambda source: "Parse error on line 2")
        self.assertEqual(problems, [
            f"{bad}:1: ASCII diagram: draw it in a mermaid block (docs/conventions.md#diagrams)",
            f"{bad}:4: Mermaid does not render: Parse error on line 2",
        ])


class MmdcErrorMessageTest(unittest.TestCase):
    def test_keeps_the_parse_error_and_drops_both_kinds_of_stack_frame(self):
        stderr = "\n".join([
            "Error: Parse error on line 2:",
            "...owchart LR  a -->|f()| b",
            "----------------------^",
            "Expecting 'SQE', 'PIPE', got 'PS'",
            "Parser.parseError (https://mermaid-cli-intercept.invalid/x/chunk-JHD7RVRK.mjs:1721:21)",
            "Parser.parse (https://mermaid-cli-intercept.invalid/x/chunk-JHD7RVRK.mjs:1797:24)",
            "    at #evaluate (file:///x/ExecutionContext.js:416:19)",
        ])
        self.assertEqual(
            cd.mmdc_error_message(stderr),
            "Error: Parse error on line 2: ...owchart LR  a -->|f()| b "
            "----------------------^ Expecting 'SQE', 'PIPE', got 'PS'")

    def test_empty_stderr_gives_empty_message(self):
        self.assertEqual(cd.mmdc_error_message(""), "")


if __name__ == "__main__":
    unittest.main()
