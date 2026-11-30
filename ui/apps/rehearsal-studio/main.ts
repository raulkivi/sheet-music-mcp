import { bootstrapStudio } from "./bootstrap.ts";
import { UnavailableStudioHost } from "./studio.ts";

bootstrapStudio(() => new UnavailableStudioHost());
