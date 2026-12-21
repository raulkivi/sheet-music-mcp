// Types for the plain JavaScript launcher (studio-host.mjs), for its tests.

export declare const MIN_NODE: string;
export declare function nodeVersionProblem(version: string): string | undefined;
export declare function importProblem(error: unknown): string | undefined;
