import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";

import { ServerConfig } from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

const layerTest = WorkspaceEntries.layer.pipe(
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(
    ServerSettings.layerTest({ allowIgnoredFiles: [".env", "AGENTS.md", "./.notes/**/*"] }),
  ),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(ServerConfig.layerTest("/tmp", { prefix: "t3code-unignored-files-" })),
  Layer.provideMerge(SecureRandom.layerWebCrypto),
  Layer.provideMerge(NodeServices.layer),
);

const makeRepository = Effect.fn(function* (files: Record<string, string>) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3code-unignored-files-" });
  yield* vcsProcess.run({ operation: "test.init", command: "git", args: ["init"], cwd });
  for (const [file, contents] of Object.entries(files)) {
    yield* fileSystem.makeDirectory(path.dirname(path.join(cwd, file)), { recursive: true });
    yield* fileSystem.writeFileString(path.join(cwd, file), contents);
  }
  return cwd;
});

it.layer(layerTest, { excludeTestServices: true })("unignoredFiles", (it) => {
  it.effect("adds only the ignored files a pattern names", () =>
    Effect.gen(function* () {
      const cwd = yield* makeRepository({
        ".gitignore": ".env\n.notes/\nsecret.txt\nnode_modules/\n",
        "app/.env": "needle",
        ".notes/deep/plan.md": "needle",
        "app/.notes/other.md": "needle",
        "secret.txt": "needle",
        "node_modules/dep/AGENTS.md": "needle",
        "src/index.ts": "needle",
      });
      const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
      const { matches } = yield* workspaceEntries.searchContents({
        cwd,
        query: "needle",
        limit: 20,
        caseSensitive: false,
        wholeWord: false,
        useRegex: false,
      });
      expect(matches.map((match) => match.path).toSorted()).toEqual([
        ".notes/deep/plan.md",
        "app/.env",
        "src/index.ts",
      ]);
    }),
  );

  it.effect("ranks a path containing the query above a full page of scattered letters", () =>
    Effect.gen(function* () {
      const loose = Array.from({ length: 20 }, (_, index) => `src/n-o-t-e-s-${index}.ts`);
      const cwd = yield* makeRepository({
        ".gitignore": ".notes/\n",
        ".notes/plan.md": "",
        ...Object.fromEntries(loose.map((file) => [file, ""])),
      });
      const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;
      const { entries } = yield* workspaceEntries.search({ cwd, query: ".note", limit: 8 });
      expect(entries).toHaveLength(8);
      expect(entries.slice(0, 2)).toEqual([
        { path: ".notes", kind: "directory" },
        { path: ".notes/plan.md", kind: "file" },
      ]);
    }),
  );
});
