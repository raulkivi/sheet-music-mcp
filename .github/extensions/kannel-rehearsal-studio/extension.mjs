import { CanvasError, createCanvas, joinSession } from "@github/copilot-sdk/extension";
import declaration from "./extension.json" with { type: "json" };
import { startStudioServer } from "./server.mjs";

const instances = new Map();
const actionHandlers = {};

function expectedActionError(error) {
  if (error instanceof CanvasError) return error;
  return new CanvasError("invalid_request", error.message);
}

for (const action of declaration.canvases[0].actions) {
  actionHandlers[action.name] = async ({ instanceId, input }) => {
    try {
      const instance = instances.get(instanceId);
      if (!instance) {
        throw new CanvasError("not_open", "Open the Kannel canvas before invoking this action.");
      }
      return await instance.perform(action.name, input);
    } catch (error) {
      throw expectedActionError(error);
    }
  };
}

const session = await joinSession({
  canvases: declaration.canvases.map((canvas) =>
    createCanvas({
      ...canvas,
      actions: canvas.actions.map((action) => ({
        ...action,
        handler: actionHandlers[action.name],
      })),
      open: async ({ instanceId }) => {
        const current = instances.get(instanceId);
        if (current) {
          return { url: current.url };
        }
        try {
          const instance = await startStudioServer(session);
          instances.set(instanceId, instance);
          return { url: instance.url };
        } catch (error) {
          throw expectedActionError(error);
        }
      },
      onClose: async ({ instanceId }) => {
        const current = instances.get(instanceId);
        if (!current) return;
        await current.close();
        instances.delete(instanceId);
      },
    }),
  ),
});
