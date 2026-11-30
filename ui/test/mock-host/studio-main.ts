import { bootstrapStudio } from "../../apps/rehearsal-studio/bootstrap.ts";
import { PlaywrightStudioHost } from "./playwright-studio-host.ts";

bootstrapStudio((bridge) => new PlaywrightStudioHost(bridge));
