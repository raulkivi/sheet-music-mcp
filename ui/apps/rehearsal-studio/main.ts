import { bootstrapStudio } from "./bootstrap.ts";
import { localStudioConnection } from "./localHost.ts";
import { UnavailableStudioHost } from "./studio.ts";

// Served by the local Studio host: its session token is in the document. Anywhere else the page
// shows that it is not connected.
const local = localStudioConnection(document, window);
if (local === undefined) bootstrapStudio(() => new UnavailableStudioHost());
else bootstrapStudio(() => local.host, local.bridge);
