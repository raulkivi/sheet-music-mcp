// Where the Studio library lives when the launch names no folder: the operating system's
// per-user application data folder, then sheet-music-studio/library. Launch configuration only
// (cli.ts); no request can read or change it.

import { posix, win32 } from "node:path";

const APP_FOLDER = "sheet-music-studio";
const LIBRARY_FOLDER = "library";

/**
 * The default library folder for `platform`, or undefined without a home folder. Linux and other
 * Unix systems follow the XDG rules ($XDG_DATA_HOME when absolute, else ~/.local/share); macOS
 * uses ~/Library/Application Support; Windows uses %LOCALAPPDATA%, else the profile's
 * AppData\Local.
 */
export function defaultLibraryFolder(platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>, home: string): string | undefined {
  if (platform === "win32") {
    const local = env.LOCALAPPDATA;
    if (local !== undefined && win32.isAbsolute(local)) return win32.join(local, APP_FOLDER, LIBRARY_FOLDER);
    return home === "" ? undefined : win32.join(home, "AppData", "Local", APP_FOLDER, LIBRARY_FOLDER);
  }
  if (platform === "darwin") return home === "" ? undefined : posix.join(home, "Library", "Application Support", APP_FOLDER, LIBRARY_FOLDER);
  const data = env.XDG_DATA_HOME;
  if (data !== undefined && posix.isAbsolute(data)) return posix.join(data, APP_FOLDER, LIBRARY_FOLDER);
  return home === "" ? undefined : posix.join(home, ".local", "share", APP_FOLDER, LIBRARY_FOLDER);
}
