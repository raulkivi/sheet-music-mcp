import { describe, expect, it } from "vitest";
import { zip } from "./testing.ts";
import { checkUpload, dataUrl, prepareUpload, sourceMediaType, uploadLabel, UPLOAD_KINDS } from "./uploads.ts";

const SCORE = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n<score-partwise version="4.0"><part-list/></score-partwise>';

describe("uploadLabel", () => {
  it("keeps only the base name, without the score extension, as a label", () => {
    expect(uploadLabel("Ave verum.musicxml")).toBe("Ave verum");
    expect(uploadLabel("Ave.XML")).toBe("Ave");
    expect(uploadLabel("Ave verum.mxl")).toBe("Ave verum");
    expect(uploadLabel("../../etc/passwd")).toBe("passwd");
    expect(uploadLabel("C:\\Users\\singer\\Kyrie.musicxml")).toBe("Kyrie");
    expect(uploadLabel("Lauda\u0000 Sion\u202e.musicxml")).toBe("Lauda Sion");
    expect(uploadLabel("S\u00fcr\u00e9 \u00c5se.musicxml")).toBe("S\u00fcr\u00e9 \u00c5se");
    expect(uploadLabel("x".repeat(500))).toHaveLength(100);
  });

  it("gives no label for a name that is empty or would read as a path", () => {
    for (const name of ["", "   ", "..", ".", "/", "file:secret.musicxml", ".musicxml"]) {
      expect(uploadLabel(name), JSON.stringify(name)).toBeUndefined();
    }
  });
});

describe("checkUpload", () => {
  it("accepts scores, page images and PDFs (phase 5), and nothing else", () => {
    expect(UPLOAD_KINDS).toEqual(["score", "source-image", "pdf"]);
    for (const kind of ["audio", "svg", "comparison", "html", "__proto__"]) {
      expect(checkUpload(kind, PNG), kind).toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    }
  });

  it("accepts partwise and timewise MusicXML text, with or without a byte order mark", () => {
    expect(checkUpload("score", Buffer.from(SCORE))).toBeUndefined();
    expect(checkUpload("score", Buffer.from(`\ufeff  ${SCORE}`))).toBeUndefined();
    expect(checkUpload("score", Buffer.from('<score-timewise version="4.0"></score-timewise>'))).toBeUndefined();
  });

  it("refuses a document type that declares its own content or names a file outside the MusicXML public types", () => {
    const body = '<score-partwise version="4.0"><part-list/></score-partwise>';
    const refused = [
      `<!DOCTYPE score-partwise [<!ENTITY a "b">]>${body}`,
      `<!DOCTYPE score-partwise [ ]>${body}`,
      `<!DOCTYPE score-partwise SYSTEM "file:///etc/passwd">${body}`,
      `<!DOCTYPE score-partwise SYSTEM "http://127.0.0.1/x.dtd">${body}`,
      `<!DOCTYPE score-partwise PUBLIC "-//Other//DTD X//EN" "http://example.com/x.dtd">${body}`,
      `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "x.dtd" [<!ENTITY % a SYSTEM "y">]>${body}`,
      `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://example.com/x.dtd">${body}`,
      `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "file:///etc/passwd">${body}`,
      `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "../../x.dtd">${body}`,
      `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org.example.com/dtds/partwise.dtd">${body}`,
      `<!doctype score-partwise SYSTEM "x">${body}`,
      `<!DOCTYPE score-partwise><!DOCTYPE score-partwise SYSTEM "x">${body}`,
      `<!ENTITY a "b">${body}`,
    ];
    for (const text of refused) {
      expect(checkUpload("score", Buffer.from(text)), text).toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    }
    expect(checkUpload("score", Buffer.from(`<!DOCTYPE score-partwise>${body}`))).toBeUndefined();
    for (const address of ["http://www.musicxml.org/dtds/partwise.dtd", "https://www.musicxml.org/dtds/timewise.dtd", "partwise.dtd"]) {
      const text = `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "${address}">${body}`;
      expect(checkUpload("score", Buffer.from(text)), address).toBeUndefined();
    }
    expect(checkUpload("score", Buffer.from(`<?xml version="1.0"?>\n<!-- note -->\n${SCORE.split("\n").slice(1).join("\n")}`))).toBeUndefined();
  });

  it("refuses content that is not uncompressed MusicXML", () => {
    const refused: Array<[string, Buffer]> = [
      ["empty", Buffer.alloc(0)],
      ["compressed .mxl", Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])],
      ["html", Buffer.from("<!doctype html><html><body><script>alert(1)</script></body></html>")],
      ["plain text", Buffer.from("score-partwise")],
      ["other xml", Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>')],
      ["longer root name", Buffer.from("<score-partwise-x/>")],
      ["root name at the very end", Buffer.from("<score-partwise")],
      ["not utf-8", Buffer.from([0x3c, 0x73, 0xff, 0xfe, 0x3e])],
      ["nul byte", Buffer.from("<score-partwise>\u0000</score-partwise>")],
      ["comment that never ends", Buffer.from("<!-- <score-partwise>")],
      ["declaration that never ends", Buffer.from("<?xml <score-partwise>")],
    ];
    for (const [name, bytes] of refused) {
      const error = checkUpload("score", bytes);
      expect(error, name).toMatchObject({ code: "UNSUPPORTED_FORMAT", recoverable: false });
      expect(error!.error, name).not.toMatch(/\//);
    }
    expect(checkUpload("score", Buffer.from([0x50, 0x4b, 0x03, 0x04]))!.error).toMatch(/compressed/i);
  });
});

describe("prepareUpload: compressed MusicXML (.mxl)", () => {
  const CAP = 1024 * 1024;
  const archive = (score: string) => zip([{ name: "META-INF/container.xml", data: '<container><rootfiles><rootfile full-path="s.musicxml"/></rootfiles></container>' }, { name: "s.musicxml", data: score }]);

  it("keeps a plain score as it is, and only the contained score of an archive", () => {
    expect(prepareUpload("score", Buffer.from(SCORE), CAP)).toEqual({ ok: true, bytes: Buffer.from(SCORE) });
    const outcome = prepareUpload("score", archive(SCORE), CAP);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(Buffer.from(outcome.bytes).toString("utf8")).toBe(SCORE);
  });

  it("checks the contained score exactly as a plain upload: a safe DOCTYPE and a score root", () => {
    const unsafe = '<?xml version="1.0"?><!DOCTYPE score-partwise [<!ENTITY x SYSTEM "file:///etc/passwd">]><score-partwise>&x;</score-partwise>';
    for (const inner of [unsafe, "<!doctype html><html><script>alert(1)</script></html>", "<svg/>"]) {
      expect(prepareUpload("score", archive(inner), CAP), inner).toMatchObject({ ok: false, error: { code: "UNSUPPORTED_FORMAT" } });
      expect(checkUpload("score", Buffer.from(inner)), inner).toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    }
    // An archive inside the archive is not unpacked again.
    expect(prepareUpload("score", zip([{ name: "s.xml", data: archive(SCORE) }]), CAP)).toMatchObject({ ok: false, error: { code: "UNSUPPORTED_FORMAT" } });
  });

  it("bounds the contained score by the score limit", () => {
    expect(prepareUpload("score", archive(SCORE), 16)).toMatchObject({ ok: false, error: { code: "FILE_TOO_LARGE" } });
  });

  it("unpacks archives for scores only: a page image or PDF that is an archive is refused", () => {
    expect(prepareUpload("source-image", archive(SCORE), CAP)).toMatchObject({ ok: false, error: { code: "UNSUPPORTED_FORMAT" } });
    expect(prepareUpload("pdf", archive(SCORE), CAP)).toMatchObject({ ok: false, error: { code: "UNSUPPORTED_FORMAT" } });
  });
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32, 2)]);
const PDF = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n", "latin1");

describe("checkUpload: page images and PDFs (phase 5)", () => {
  it("takes a page image only when its bytes are PNG or JPEG, and a PDF only when they are a PDF", () => {
    expect(checkUpload("source-image", PNG)).toBeUndefined();
    expect(checkUpload("source-image", JPEG)).toBeUndefined();
    expect(checkUpload("pdf", PDF)).toBeUndefined();
    expect(checkUpload("source-image", PDF)).toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    expect(checkUpload("pdf", PNG)).toMatchObject({ code: "UNSUPPORTED_FORMAT" });
  });

  it("refuses SVG, HTML, other images and anything else, whatever the name or the kind asked for", () => {
    const refused: Array<[string, Buffer]> = [
      ["empty", Buffer.alloc(0)],
      ["svg", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
      ["svg with declaration", Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>')],
      ["html", Buffer.from("<!doctype html><html><script>alert(1)</script></html>")],
      ["gif", Buffer.from("GIF89a\u0001\u0000")],
      ["webp", Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBPVP8 ")],
      ["tiff", Buffer.from([0x49, 0x49, 0x2a, 0x00])],
      ["zip", Buffer.from([0x50, 0x4b, 0x03, 0x04])],
      ["truncated png", PNG.subarray(0, 4)],
      ["truncated jpeg", JPEG.subarray(0, 2)],
      ["pdf later in the file", Buffer.concat([Buffer.from(" "), PDF])],
      ["score", Buffer.from('<score-partwise version="4.0"/>')],
    ];
    for (const [name, bytes] of refused) {
      expect(checkUpload("source-image", bytes), name).toMatchObject({ code: "UNSUPPORTED_FORMAT", recoverable: false });
      expect(checkUpload("pdf", bytes), name).toMatchObject({ code: "UNSUPPORTED_FORMAT", recoverable: false });
    }
  });

  it("names the media type by content, and builds the data URL omr-mcp takes", () => {
    expect(sourceMediaType(PNG)).toBe("image/png");
    expect(sourceMediaType(JPEG)).toBe("image/jpeg");
    expect(sourceMediaType(PDF)).toBe("application/pdf");
    expect(sourceMediaType(Buffer.from("<svg/>"))).toBeUndefined();
    expect(dataUrl(PNG)).toBe(`data:image/png;base64,${PNG.toString("base64")}`);
    expect(dataUrl(PDF)).toBe(`data:application/pdf;base64,${PDF.toString("base64")}`);
    expect(dataUrl(Buffer.from("<html>"))).toBeUndefined();
  });

  it("keeps a page's file name, extension included, as its label", () => {
    expect(uploadLabel("Page 1.png")).toBe("Page 1.png");
    expect(uploadLabel("/home/singer/handout.pdf")).toBe("handout.pdf");
  });
});
