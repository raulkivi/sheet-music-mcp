"""Pages on fixed paper: padded when short, shrunk when too tall (REN-6)."""

import re

from render_mcp.paper import fit_to_paper


def page(width, height):
    return f'<?xml version="1.0"?>\n<svg width="{width}px" height="{height}px" xmlns="http://www.w3.org/2000/svg"><rect/></svg>'


def root_and_transform(svg):
    root = re.match(r"<svg\b[^>]*>", svg)[0]
    transform = re.search(r'<g transform="([^"]*)"', svg)[1]
    return root, transform


class TestFitToPaper:
    def test_a_short_page_sits_at_the_top_of_the_sheet_unscaled(self):
        root, transform = root_and_transform(fit_to_paper(page(2100, 1000), 2100, 2970))
        assert 'width="2100px" height="2970px"' in root
        assert transform == "translate(0,0) scale(1)"

    def test_a_tall_page_is_shrunk_to_the_sheet_and_centered(self):
        root, transform = root_and_transform(fit_to_paper(page(2100, 5940), 2100, 2970))
        assert 'height="2970px"' in root
        assert transform == "translate(525,0) scale(0.5)"

    def test_the_page_keeps_its_content_and_loses_its_declaration(self):
        svg = fit_to_paper(page(100, 100), 200, 200)
        assert "<rect/>" in svg and "<?xml" not in svg

    def test_svg_without_pixel_size_is_unchanged(self):
        svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>'
        assert fit_to_paper(svg, 10, 10) == svg
