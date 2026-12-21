// Public entry of the local Rehearsal Studio host (ui/docs/rehearsal-studio-host-design.md).

export { HOST_TOOL_ALLOWLIST, HOST_WORKFLOWS, isAllowedTool, isKnownServer, isPageCallable } from "./allowlist.ts";
export { CallLimiter, CallRefused, DEFAULT_CALL_LIMITS, type CallLimits } from "./callLimiter.ts";
export { LaunchError, stdioConnector, type Connector, type ServerConnection, type StdioConnectorOptions } from "./connection.ts";
export {
  createStudioHost,
  DEFAULT_MAX_UPLOAD_BYTES,
  LocalStudioHost,
  MAX_ARGS_BYTES,
  type CreateStudioHostOptions,
  type StudioUploads,
  type UploadedFile,
} from "./host.ts";
export { ReferenceStore } from "./referenceStore.ts";
export {
  checkoutConfig,
  ConfigError,
  launchSpec,
  parseHostConfig,
  type HostConfig,
  type LaunchSource,
  type LaunchSpec,
} from "./launchConfig.ts";
export { ServerPool } from "./pool.ts";
export { publicMessage } from "./publicMessage.ts";
export { stopOnSignals } from "./shutdown.ts";
export { startStudioServer, type StudioServer, type StudioServerOptions } from "./http/server.ts";
export { loopbackAddress, LOOPBACK_ADDRESSES } from "./http/loopback.ts";
export { createRunFolder, removeStaleRunFolders, RUN_FOLDER_PREFIX } from "./runFolders.ts";
