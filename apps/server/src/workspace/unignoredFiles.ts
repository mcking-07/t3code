import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type {
  ProjectEntry,
  ProjectSearchContentsInput,
  ProjectSearchContentsResult,
  ProjectSearchEntriesInput,
  ProjectSearchEntriesResult,
} from "@t3tools/contracts/project";
import { PATH_QUERY_PREFIX_PATTERN, scoreQueryMatch } from "@t3tools/shared/searchRanking";

import { ServerSettingsService } from "../serverSettings.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import type { WorkspaceSearchIndex } from "./WorkspaceSearchIndex.ts";

const CACHE_TTL_MS = 30_000;
const MAX_NAMED_FIRST = 5;

/** A pattern without a slash matches at any depth; one with a slash starts at the workspace root. */
function toPathspec(pattern: string): string {
  const normalized = pattern
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.?\/)+/, "");
  return normalized.includes("/") ? `:(glob)${normalized}` : `:(glob)**/${normalized}`;
}

// Git lists only the files, so their folders are added to be mentioned too.
function withParentFolders(files: ReadonlyArray<string>): ReadonlyArray<ProjectEntry> {
  const folders = new Set<string>();
  for (const file of files) {
    for (let end = file.lastIndexOf("/"); end > 0; end = file.lastIndexOf("/", end - 1)) {
      folders.add(file.slice(0, end));
    }
  }
  return [
    ...Array.from(folders, (path): ProjectEntry => ({ path, kind: "directory" })),
    ...files.map((path): ProjectEntry => ({ path, kind: "file" })),
  ];
}

/** 0 when the query is the whole name, 1 when the path contains it, 2 for scattered letters. */
function matchTier(entryPath: string, query: string): number {
  const candidate = `/${entryPath.toLowerCase()}`;
  const isNamed = [`/${query}`, `/.${query}`].some((name) => {
    const start = candidate.lastIndexOf(name);
    const rest = candidate.slice(start + name.length);
    return start !== -1 && (rest === "" || (rest.startsWith(".") && !rest.includes("/")));
  });
  return isNamed ? 0 : candidate.includes(query) ? 1 : 2;
}

// Un-ignored files keep a quarter of the results, or a full index page would always hide them.
const reservedFor = (limit: number) => Math.floor(limit / 4);

function shareLimit<A>(indexed: ReadonlyArray<A>, unignored: ReadonlyArray<A>, limit: number) {
  const extra = unignored.slice(0, Math.max(reservedFor(limit), limit - indexed.length));
  return { kept: indexed.slice(0, limit - extra.length), extra };
}

/** Adds the gitignored files that `allowIgnoredFiles` names to the results of a workspace search. */
export const make = Effect.gen(function* () {
  const vcsProcess = yield* VcsProcess.VcsProcess;
  const settings = yield* Effect.serviceOption(ServerSettingsService);
  const cache = new Map<string, { files: ReadonlyArray<string>; at: number }>();

  const readPatterns = Option.match(settings, {
    onNone: () => Effect.succeed<ReadonlyArray<string>>([]),
    onSome: (service) =>
      service.getSettings.pipe(
        Effect.map(({ allowIgnoredFiles }) => allowIgnoredFiles),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      ),
  });

  const list = Effect.fn("unignoredFiles.list")(function* (cwd: string) {
    const now = yield* Clock.currentTimeMillis;
    const cached = cache.get(cwd);
    if (cached && now - cached.at < CACHE_TTL_MS) return cached.files;
    const patterns = yield* readPatterns;
    if (patterns.length === 0) return [];
    const pathspecs = patterns.map(toPathspec);
    // Packages ship files such as AGENTS.md, so only a pattern that names node_modules reaches them.
    if (!patterns.some((pattern) => pattern.includes("node_modules"))) {
      pathspecs.push(":(exclude,glob)**/node_modules/**");
    }
    const files = yield* vcsProcess
      .run({
        operation: "unignoredFiles.list",
        command: "git",
        args: [
          ...VcsProcess.WORKSPACE_GIT_HARDENED_CONFIG_ARGS,
          "ls-files",
          "--others",
          "--ignored",
          "--exclude-standard",
          "-z",
          "--",
          ...pathspecs,
        ],
        cwd,
        timeoutMs: 20_000,
        maxOutputBytes: 16 * 1024 * 1024,
        outputMode: "truncate",
        appendTruncationMarker: false,
      })
      .pipe(
        // What follows the last NUL is empty, or a path that was cut off.
        Effect.map(({ stdout }) => stdout.split("\0").slice(0, -1)),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      );
    cache.set(cwd, { files, at: now });
    return files;
  });

  const addToSearch = Effect.fn("unignoredFiles.addToSearch")(function* (
    cwd: string,
    input: ProjectSearchEntriesInput,
    result: ProjectSearchEntriesResult,
  ): Effect.fn.Return<ProjectSearchEntriesResult> {
    const query = input.query.trim().replace(PATH_QUERY_PREFIX_PATTERN, "").toLowerCase();
    if (!query || input.kind === "directory" || input.imageOnly) return result;
    const indexed = new Set(result.entries.map((entry) => entry.path));
    const matches = withParentFolders(yield* list(cwd))
      .flatMap((entry) => {
        if (indexed.has(entry.path) || (input.kind === "file" && entry.kind !== "file")) return [];
        const score = scoreQueryMatch({
          value: entry.path.toLowerCase(),
          query,
          exactBase: 0,
          prefixBase: 100,
          boundaryBase: 200,
          includesBase: 300,
          fuzzyBase: 400,
          boundaryMarkers: ["/", "-", "_", "."],
        });
        return score === null ? [] : [{ entry, score, tier: matchTier(entry.path, query) }];
      })
      .toSorted((left, right) => left.tier - right.tier || left.score - right.score);
    if (matches.length === 0) return result;

    const { kept, extra } = shareLimit(
      result.entries.map((entry) => ({ entry, tier: matchTier(entry.path, query) })),
      // A few named ones at most, or a folder full of `plan.md` files would bury the project's own.
      matches.map(({ entry, tier }, index) => ({
        entry,
        tier: index < MAX_NAMED_FIRST ? tier : Math.max(tier, 1),
      })),
      input.limit,
    );
    return {
      entries: [...kept, ...extra]
        .toSorted((left, right) => left.tier - right.tier)
        .map(({ entry }) => entry),
      truncated: result.truncated || result.entries.length + matches.length > input.limit,
    };
  });

  const addToContents = Effect.fn("unignoredFiles.addToContents")(function* (
    cwd: string,
    input: ProjectSearchContentsInput,
    result: ProjectSearchContentsResult,
    searchFileContents: WorkspaceSearchIndex["Service"]["searchFileContents"],
  ): Effect.fn.Return<ProjectSearchContentsResult> {
    // A `.ignore` file can put a gitignored file in the index too.
    const indexed = new Set(result.matches.map((match) => match.path));
    const unsearched = (yield* list(cwd)).filter((path) => !indexed.has(path));
    const limit = Math.max(reservedFor(input.limit), input.limit - result.matches.length);
    if (unsearched.length === 0 || limit === 0) return result;
    const found = yield* searchFileContents({ ...input, limit }, unsearched);
    const { kept, extra } = shareLimit(result.matches, found.matches, input.limit);
    return {
      ...result,
      matches: [...kept, ...extra],
      truncated: result.truncated || found.truncated || kept.length < result.matches.length,
    };
  });

  return { addToSearch, addToContents, forget: (cwd: string) => cache.delete(cwd) };
});
