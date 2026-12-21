import { describe, expect, it } from "vitest";
import { defaultLibraryFolder } from "./libraryLocation.ts";

describe("defaultLibraryFolder", () => {
  it("uses XDG_DATA_HOME on Linux, else ~/.local/share", () => {
    expect(defaultLibraryFolder("linux", { XDG_DATA_HOME: "/data/me" }, "/home/me")).toBe("/data/me/sheet-music-studio/library");
    expect(defaultLibraryFolder("linux", {}, "/home/me")).toBe("/home/me/.local/share/sheet-music-studio/library");
    // The XDG rules ignore a relative value.
    expect(defaultLibraryFolder("linux", { XDG_DATA_HOME: "relative/data" }, "/home/me")).toBe("/home/me/.local/share/sheet-music-studio/library");
    expect(defaultLibraryFolder("freebsd", { XDG_DATA_HOME: "" }, "/home/me")).toBe("/home/me/.local/share/sheet-music-studio/library");
  });

  it("uses Application Support on macOS", () => {
    expect(defaultLibraryFolder("darwin", { XDG_DATA_HOME: "/ignored" }, "/Users/me")).toBe("/Users/me/Library/Application Support/sheet-music-studio/library");
  });

  it("uses LOCALAPPDATA on Windows, else the profile's AppData\\Local", () => {
    expect(defaultLibraryFolder("win32", { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }, "C:\\Users\\me")).toBe(
      "C:\\Users\\me\\AppData\\Local\\sheet-music-studio\\library",
    );
    expect(defaultLibraryFolder("win32", {}, "C:\\Users\\me")).toBe("C:\\Users\\me\\AppData\\Local\\sheet-music-studio\\library");
  });

  it("has no folder without a home folder", () => {
    expect(defaultLibraryFolder("linux", {}, "")).toBeUndefined();
    expect(defaultLibraryFolder("win32", {}, "")).toBeUndefined();
  });
});
