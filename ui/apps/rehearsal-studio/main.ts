import { bootstrapStudio } from "./bootstrap.ts";
import { browserFiles } from "./browserFiles.ts";
import { localStudioConnection } from "./localHost.ts";
import { UnavailableStudioHost } from "./studio.ts";

// Served by the local Studio host: its session token is in the document. Anywhere else the page
// shows that it is not connected.
const local = localStudioConnection(document, window, browserFiles(document));
if (local === undefined) bootstrapStudio(() => new UnavailableStudioHost());
else bootstrapStudio(() => local.host, local.bridge, local.options);
