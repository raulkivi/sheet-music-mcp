import { describe, expect, it } from "vitest";
import { checkUpload, uploadLabel, UPLOAD_KINDS } from "./uploads.ts";

const SCORE = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n<score-partwise version="4.0"><part-list/></score-partwise>';

describe("uploadLabel", () => {
  it("keeps only the base name, without the score extension, as a label", () => {
    expect(uploadLabel("Ave verum.musicxml")).toBe("Ave verum");
    expect(uploadLabel("Ave.XML")).toBe("Ave");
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
  it("accepts scores only in this phase", () => {
    expect(UPLOAD_KINDS).toEqual(["score"]);
    expect(checkUpload("source-image", Buffer.from("\u0089PNG"))).toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    expect(checkUpload("pdf", Buffer.from("%PDF-1.7"))).toMatchObject({ code: "UNSUPPORTED_FORMAT" });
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
