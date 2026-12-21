import { afterEach, describe, expect, it, vi } from "vitest";
import { browserFiles, type FilesDocument } from "./browserFiles.ts";

/** A stand-in element: attributes, listeners, and whether it was clicked, added and removed. */
class FakeElement {
  readonly listeners = new Map<string, () => void>();
  readonly style: Record<string, string> = {};
  type = "";
  accept = "";
  multiple = false;
  hidden = false;
  href = "";
  download = "";
  rel = "";
  files: unknown[] | null = null;
  clicked = false;
  attached = false;

  constructor(readonly tag: string) {}

  addEventListener(type: string, listener: () => void): void {
    this.listeners.set(type, listener);
  }

  click(): void {
    this.clicked = true;
  }

  remove(): void {
    this.attached = false;
  }

  fire(type: string): void {
    this.listeners.get(type)?.();
  }
}

function fakeDocument(): { doc: FilesDocument; created: FakeElement[] } {
  const created: FakeElement[] = [];
  const doc = {
    createElement(tag: string) {
      const element = new FakeElement(tag);
      created.push(element);
      return element;
    },
    body: {
      append(element: FakeElement) {
        element.attached = true;
      },
    },
  } as unknown as FilesDocument;
  return { doc, created };
}

afterEach(() => vi.useRealTimers());

describe("browserFiles.pick", () => {
  it("opens a hidden file input for the asked kinds and resolves with the chosen files", async () => {
    const { doc, created } = fakeDocument();
    const pending = browserFiles(doc).pick(["score"], true);
    const [input] = created;
    expect(input).toMatchObject({ tag: "input", type: "file", multiple: true, hidden: true, attached: true, clicked: true });
    expect(input!.accept).toBe(".musicxml,.xml,.mxl,application/vnd.recordare.musicxml+xml,application/vnd.recordare.musicxml");
    const file = { name: "a.musicxml", arrayBuffer: async () => new ArrayBuffer(0) };
    input!.files = [file];
    input!.fire("change");
    expect(await pending).toEqual([file]);
    expect(input!.attached).toBe(false);
  });

  it("resolves with no files when the picker is dismissed", async () => {
    const { doc, created } = fakeDocument();
    const pending = browserFiles(doc).pick(["score"], false);
    expect(created[0]!.multiple).toBe(false);
    created[0]!.fire("cancel");
    expect(await pending).toEqual([]);
    expect(created[0]!.attached).toBe(false);
  });
});

describe("browserFiles.save", () => {
  it("offers the bytes as a download under the given name and frees the object URL afterwards", () => {
    vi.useFakeTimers();
    const { doc, created } = fakeDocument();
    const urls = { create: vi.fn((_blob: Blob) => "blob:http://127.0.0.1/1"), revoke: vi.fn() };
    browserFiles(doc, urls).save("Ave.pdf", "application/pdf", new TextEncoder().encode("%PDF-"));
    const [anchor] = created;
    expect(anchor).toMatchObject({ tag: "a", href: "blob:http://127.0.0.1/1", download: "Ave.pdf", rel: "noopener", clicked: true, attached: false });
    const blob = urls.create.mock.calls[0]![0];
    expect(blob.type).toBe("application/pdf");
    expect(blob.size).toBe(5);
    expect(urls.revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(urls.revoke).toHaveBeenCalledWith("blob:http://127.0.0.1/1");
  });
});
