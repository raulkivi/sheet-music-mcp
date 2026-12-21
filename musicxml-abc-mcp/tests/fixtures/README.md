# musicxml-abc-mcp Test Fixtures

## Fixture Files

This directory is intentionally sparse. The unit and protocol tests use inline
MusicXML/ABC strings defined directly in the test files.

Integration tests reuse the SATB MXL fixtures from `../tests/fixtures/scores/`.

## Running Integration Tests

```bash
cd musicxml-abc-mcp
VIRTUAL_ENV= .venv/bin/pytest tests/ -v -m integration
```

Integration tests read the committed fixtures in `../tests/fixtures/scores/`
(original scores; see the README there).
