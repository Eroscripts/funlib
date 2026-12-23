import { downloadZip } from "client-zip";
import { Funscript } from "../../src/index";
import { axisLikes, speedToHexCached } from "../../src/utils/converter";
import { actionsAverageSpeed } from "../../src/utils/manipulations";
import { absSpeedBetween } from "../../src/utils/misc";

export type OutputVersion = "1.1" | "2.0";
export type MissingStrokeMode = "error" | "empty-base" | "leave";

export interface InputScriptFile {
  /** Normalized forward-slash relative path, e.g. "Pack/Video.pitch.funscript" */
  path: string;
  text: string;
}

export interface MergedGroup {
  kind: "merged";
  dir: string;
  title: string;
  outputPath: string;
  sourcePaths: string[];
  removedPaths: string[];
  axes: string[];
  script: Funscript;
}

export interface ReformatGroup {
  kind: "reformat";
  reason: "version" | "format";
  fromVersion?: string;
  toVersion: string;
  dir: string;
  title: string;
  outputPath: string;
  sourcePaths: string[];
  axes: string[];
  script: Funscript;
  formattedText: string;
}

export interface UntouchedGroup {
  kind: "untouched";
  reason: "standalone" | "already-multi-axis" | "missing-stroke-left";
  dir: string;
  title: string;
  sourcePaths: string[];
  axes: string[];
  script?: Funscript;
}

export interface ErrorGroup {
  kind: "error";
  dir: string;
  title: string;
  sourcePaths: string[];
  message: string;
}

export type PlanItem =
  MergedGroup | ReformatGroup | UntouchedGroup | ErrorGroup;

export interface MergePlan {
  items: PlanItem[];
  merged: MergedGroup[];
  reformatted: ReformatGroup[];
  untouched: UntouchedGroup[];
  errors: ErrorGroup[];
  totalInputFiles: number;
  totalOutputFiles: number;
  filesSaved: number;
}

const axisLikeByLower = new Map(axisLikes.map((a) => [a.toLowerCase(), a]));

export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\/+/, "");
}

const VIDEO_EXTS = new Set([
  ".mp4",
  ".mkv",
  ".webm",
  ".mov",
  ".avi",
  ".m4v",
  ".wmv",
  ".flv",
  ".mpg",
  ".mpeg",
  ".ts",
]);

const IGNORED_DIRS = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "__macosx",
  "$recycle.bin",
  "system volume information",
  ".trash",
  ".trash-1000",
  ".vscode",
  ".idea",
]);

export function isIgnoredDirName(name: string): boolean {
  return IGNORED_DIRS.has(name.toLowerCase());
}

export function isFunscriptPath(path: string): boolean {
  return path.toLowerCase().endsWith(".funscript");
}

export function isVideoPath(path: string): boolean {
  const lower = path.toLowerCase();
  const dot = lower.lastIndexOf(".");
  return dot >= 0 && VIDEO_EXTS.has(lower.slice(dot));
}

function splitDirStemExt(path: string): {
  dir: string;
  stem: string;
  ext: string;
} {
  const norm = normalizePath(path);
  const slash = norm.lastIndexOf("/");
  const dir = slash >= 0 ? norm.slice(0, slash + 1) : "";
  const name = slash >= 0 ? norm.slice(slash + 1) : norm;
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { dir, stem: name, ext: "" };
  return { dir, stem: name.slice(0, dot), ext: name.slice(dot) };
}

/**
 * Canonicalize the trailing ".funscript" and optional known axis suffix
 * case-insensitively so FunscriptFile recognizes ".FUNSCRIPT" and ".Pitch.funscript".
 */
export function canonicalizeFunscriptPath(path: string): string {
  const normalized = normalizePath(path);
  const parts = normalized.split(".");
  if (parts.at(-1)?.toLowerCase() === "funscript") {
    parts[parts.length - 1] = "funscript";
    if (parts.length >= 3) {
      const maybeAxis = parts.at(-2)?.toLowerCase();
      const canonicalAxis = maybeAxis
        ? axisLikeByLower.get(maybeAxis)
        : undefined;
      if (canonicalAxis) {
        parts[parts.length - 2] = canonicalAxis;
      }
    }
  }
  return parts.join(".");
}

export function buildMergePlan(
  files: InputScriptFile[],
  options: { missingStroke: MissingStrokeMode; version?: OutputVersion },
): MergePlan {
  const { missingStroke } = options;
  const targetVersion: OutputVersion = options.version ?? "2.0";
  const items: PlanItem[] = [];
  const parsedSingle: {
    script: Funscript;
    originalPath: string;
    originalText: string;
  }[] = [];
  const allInputPathsLower = new Set(
    files.map((f) => normalizePath(f.path).toLowerCase()),
  );

  for (const entry of files) {
    const originalPath = normalizePath(entry.path);
    const canonicalPath = canonicalizeFunscriptPath(originalPath);
    let json: unknown;
    try {
      json = JSON.parse(entry.text);
    } catch (err) {
      const file = new Funscript.File(canonicalPath);
      items.push({
        kind: "error",
        dir: file.dir,
        title: file.title,
        sourcePaths: [originalPath],
        message: `Invalid JSON: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }

    if (!json || typeof json !== "object" || Array.isArray(json)) {
      const file = new Funscript.File(canonicalPath);
      items.push({
        kind: "error",
        dir: file.dir,
        title: file.title,
        sourcePaths: [originalPath],
        message: "Invalid funscript: expected a JSON object",
      });
      continue;
    }

    let script: Funscript;
    try {
      script = new Funscript(json, { file: canonicalPath });
    } catch (err) {
      const file = new Funscript.File(canonicalPath);
      items.push({
        kind: "error",
        dir: file.dir,
        title: file.title,
        sourcePaths: [originalPath],
        message: `Failed to parse funscript: ${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }

    if (script.listChannels.length > 0) {
      const file = script.file ?? new Funscript.File(canonicalPath);
      const axes = [
        "stroke",
        ...script.listChannels.map((c) => c.channel || "unknown"),
      ];
      const formattedText = script.toJsonText({ version: targetVersion });
      const rawVersion =
        typeof (json as Record<string, unknown>).version === "string"
          ? ((json as Record<string, unknown>).version as string)
          : undefined;
      if (rawVersion !== targetVersion) {
        items.push({
          kind: "reformat",
          reason: "version",
          fromVersion: rawVersion ?? "1.1",
          toVersion: targetVersion,
          dir: file.dir,
          title: file.title,
          outputPath: originalPath,
          sourcePaths: [originalPath],
          axes,
          script,
          formattedText,
        });
      } else if (entry.text.trim() !== formattedText.trim()) {
        items.push({
          kind: "reformat",
          reason: "format",
          toVersion: targetVersion,
          dir: file.dir,
          title: file.title,
          outputPath: originalPath,
          sourcePaths: [originalPath],
          axes,
          script,
          formattedText,
        });
      } else {
        items.push({
          kind: "untouched",
          reason: "already-multi-axis",
          dir: file.dir,
          title: file.title,
          sourcePaths: [originalPath],
          axes,
          script,
        });
      }
    } else {
      parsedSingle.push({ script, originalPath, originalText: entry.text });
    }
  }

  // Group single-axis scripts by directory + title (matches Funscript.mergeMultiAxis)
  const grouped = new Map<
    string,
    { script: Funscript; originalPath: string; originalText: string }[]
  >();
  for (const entry of parsedSingle) {
    const file = entry.script.file;
    const key = file ? `${file.dir}${file.title}` : "[unnamed]";
    const bucket = grouped.get(key);
    if (bucket) bucket.push(entry);
    else grouped.set(key, [entry]);
  }

  for (const group of grouped.values()) {
    const firstFile = group[0].script.file!;
    const sourcePaths = group.map((g) => g.originalPath).sort();
    const sourcePathsLower = new Set(sourcePaths.map((p) => p.toLowerCase()));

    if (group.length === 1) {
      const only = group[0];
      const formattedText = only.script.toJsonText({ version: "1.0" });
      if (only.originalText.trim() !== formattedText.trim()) {
        items.push({
          kind: "reformat",
          reason: "format",
          toVersion: "1.0",
          dir: firstFile.dir,
          title: firstFile.title,
          outputPath: only.originalPath,
          sourcePaths,
          axes: [only.script.channel || "stroke"],
          script: only.script,
          formattedText,
        });
      } else {
        items.push({
          kind: "untouched",
          reason: "standalone",
          dir: firstFile.dir,
          title: firstFile.title,
          sourcePaths,
          axes: [only.script.channel || "stroke"],
          script: only.script,
        });
      }
      continue;
    }

    try {
      const result = Funscript.mergeMultiAxis(
        group.map((g) => g.script),
        { missingStroke },
      );
      if (result.length === 1 && result[0].listChannels.length > 0) {
        const mergedScript = result[0];
        const baseEntry = group.find((g) => !g.script.channel);
        const outputPath =
          baseEntry?.originalPath ??
          mergedScript.file?.filePath ??
          `${firstFile.dir}${firstFile.title}.funscript`;

        // Prevent overwriting an unrelated existing file (e.g. an already-multi-axis
        // script when merging orphaned secondary axes with missingStroke: "empty-base").
        if (
          allInputPathsLower.has(outputPath.toLowerCase()) &&
          !sourcePathsLower.has(outputPath.toLowerCase())
        ) {
          items.push({
            kind: "error",
            dir: firstFile.dir,
            title: firstFile.title,
            sourcePaths,
            message: `Output path "${outputPath}" collides with an existing file (such as an already multi-axis script)`,
          });
          continue;
        }

        const outputPathLower = outputPath.toLowerCase();
        const removedPaths = sourcePaths.filter(
          (p) => p.toLowerCase() !== outputPathLower,
        );
        const axes = [
          ...(mergedScript.actions.length > 0
            ? ["stroke"]
            : ["stroke (empty)"]),
          ...mergedScript.listChannels.map((c) => c.channel || "unknown"),
        ];
        items.push({
          kind: "merged",
          dir: firstFile.dir,
          title: firstFile.title,
          outputPath,
          sourcePaths,
          removedPaths,
          axes,
          script: mergedScript,
        });
      } else {
        items.push({
          kind: "untouched",
          reason: "missing-stroke-left",
          dir: firstFile.dir,
          title: firstFile.title,
          sourcePaths,
          axes: group.map((g) => g.script.channel || "stroke"),
        });
      }
    } catch (err) {
      items.push({
        kind: "error",
        dir: firstFile.dir,
        title: firstFile.title,
        sourcePaths,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  items.sort(
    (a, b) => a.dir.localeCompare(b.dir) || a.title.localeCompare(b.title),
  );

  const merged = items.filter((i): i is MergedGroup => i.kind === "merged");
  const reformatted = items.filter(
    (i): i is ReformatGroup => i.kind === "reformat",
  );
  const untouched = items.filter(
    (i): i is UntouchedGroup => i.kind === "untouched",
  );
  const errors = items.filter((i): i is ErrorGroup => i.kind === "error");

  const totalInputFiles = files.length;
  const filesSaved = merged.reduce(
    (sum, g) => sum + (g.sourcePaths.length - 1),
    0,
  );
  const totalOutputFiles = totalInputFiles - filesSaved;

  return {
    items,
    merged,
    reformatted,
    untouched,
    errors,
    totalInputFiles,
    totalOutputFiles,
    filesSaved,
  };
}

export async function buildBackupZip(
  files: InputScriptFile[],
  plan: MergePlan,
): Promise<Uint8Array> {
  const entries: { name: string; input: string }[] = [];
  const byPath = new Map(files.map((f) => [normalizePath(f.path), f.text]));
  const touchedPaths = new Set([
    ...plan.merged.flatMap((g) => g.sourcePaths),
    ...plan.reformatted.flatMap((g) => g.sourcePaths),
  ]);

  for (const path of touchedPaths) {
    const original = byPath.get(path);
    if (original !== undefined) entries.push({ name: path, input: original });
  }

  return new Uint8Array(
    await downloadZip(entries, { compress: true }).arrayBuffer(),
  );
}

export interface FolderNode {
  name: string;
  /** Trailing-slash normalized path, e.g. "Pack B/Nested/", or "" for root */
  path: string;
  children: FolderNode[];
  items: PlanItem[];
  /** Videos in this folder whose stem did not match any script item */
  unmatchedVideos: string[];
  /** Videos grouped into matching script items, keyed by itemKey(item) */
  itemVideos: Map<string, string[]>;
  mergedCount: number;
  reformatCount: number;
  untouchedCount: number;
  errorCount: number;
  filesSaved: number;
}

export type TreeRow =
  | {
      kind: "folder";
      key: string;
      depth: number;
      node: FolderNode;
      collapsed: boolean;
    }
  | {
      kind: "video";
      key: string;
      depth: number;
      path: string;
    }
  | {
      kind: "item";
      key: string;
      depth: number;
      item: PlanItem;
      videos: string[];
      expandable: boolean;
      expanded: boolean;
    }
  | {
      kind: "source";
      key: string;
      depth: number;
      path: string;
      action: "removed" | "source" | "ignored-video";
    };

export function itemKey(item: PlanItem): string {
  return `${item.kind}:${item.dir}${item.title}:${item.sourcePaths.join(",")}`;
}

function makeFolder(name: string, path: string): FolderNode {
  return {
    name,
    path,
    children: [],
    items: [],
    unmatchedVideos: [],
    itemVideos: new Map(),
    mergedCount: 0,
    reformatCount: 0,
    untouchedCount: 0,
    errorCount: 0,
    filesSaved: 0,
  };
}

export function buildFileTree(
  items: PlanItem[],
  videos: string[] = [],
  dirPaths: string[] = [],
): FolderNode {
  const root = makeFolder("", "");
  const byPath = new Map<string, FolderNode>([["", root]]);

  function ensureFolder(dir: string): FolderNode {
    const clean = normalizePath(dir).replace(/\/+$/, "");
    if (!clean) return root;
    let current = root;
    let acc = "";
    for (const seg of clean.split("/")) {
      acc += `${seg}/`;
      let next = byPath.get(acc);
      if (!next) {
        next = makeFolder(seg, acc);
        byPath.set(acc, next);
        current.children.push(next);
      }
      current = next;
    }
    return current;
  }

  for (const dirPath of dirPaths) {
    ensureFolder(dirPath);
  }

  const itemByStem = new Map<string, { folder: FolderNode; key: string }>();
  for (const item of items) {
    const folder = ensureFolder(item.dir);
    folder.items.push(item);
    const stemKey = `${normalizePath(item.dir)}${item.title}`.toLowerCase();
    if (!itemByStem.has(stemKey)) {
      itemByStem.set(stemKey, { folder, key: itemKey(item) });
    }
  }

  for (const videoPath of videos) {
    const norm = normalizePath(videoPath);
    const { dir, stem } = splitDirStemExt(norm);
    const stemKey = `${dir}${stem}`.toLowerCase();
    const matched = itemByStem.get(stemKey);
    if (matched) {
      const list = matched.folder.itemVideos.get(matched.key);
      if (list) list.push(norm);
      else matched.folder.itemVideos.set(matched.key, [norm]);
    } else {
      ensureFolder(dir).unmatchedVideos.push(norm);
    }
  }

  function finalize(node: FolderNode) {
    node.children.sort((a, b) => a.name.localeCompare(b.name));
    node.items.sort((a, b) => a.title.localeCompare(b.title));
    node.unmatchedVideos.sort((a, b) => a.localeCompare(b));
    for (const list of node.itemVideos.values()) {
      list.sort((a, b) => a.localeCompare(b));
    }
    for (const child of node.children) {
      finalize(child);
      node.mergedCount += child.mergedCount;
      node.reformatCount += child.reformatCount;
      node.untouchedCount += child.untouchedCount;
      node.errorCount += child.errorCount;
      node.filesSaved += child.filesSaved;
    }
    for (const item of node.items) {
      if (item.kind === "merged") {
        node.mergedCount++;
        node.filesSaved += item.sourcePaths.length - 1;
      } else if (item.kind === "reformat") {
        node.reformatCount++;
      } else if (item.kind === "untouched") {
        node.untouchedCount++;
      } else {
        node.errorCount++;
      }
    }
  }

  finalize(root);
  return root;
}

export function flattenFileTree(
  root: FolderNode,
  collapsedFolders: ReadonlySet<string>,
  collapsedItems: ReadonlySet<string>,
  rootName?: string,
): TreeRow[] {
  const rows: TreeRow[] = [];

  function walk(node: FolderNode, depth: number) {
    for (const child of node.children) {
      const collapsed = collapsedFolders.has(child.path);
      rows.push({
        kind: "folder",
        key: `folder:${child.path}`,
        depth,
        node: child,
        collapsed,
      });
      if (!collapsed) {
        walk(child, depth + 1);
      }
    }

    type Entry =
      | { sortKey: string; kind: "item"; item: PlanItem }
      | { sortKey: string; kind: "video"; path: string };
    const entries: Entry[] = [
      ...node.items.map((item) => ({
        sortKey:
          item.kind === "merged"
            ? item.outputPath.toLowerCase()
            : (item.sourcePaths[0] ?? item.title).toLowerCase(),
        kind: "item" as const,
        item,
      })),
      ...node.unmatchedVideos.map((path) => ({
        sortKey: path.toLowerCase(),
        kind: "video" as const,
        path,
      })),
    ];
    entries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

    for (const entry of entries) {
      if (entry.kind === "video") {
        rows.push({
          kind: "video",
          key: `video:${entry.path}`,
          depth,
          path: entry.path,
        });
        continue;
      }
      const item = entry.item;
      const key = itemKey(item);
      const videos = node.itemVideos.get(key) ?? [];
      const nestedPaths =
        item.kind === "merged"
          ? item.removedPaths
          : item.sourcePaths.length > 1
            ? item.sourcePaths
            : [];
      const expandable = nestedPaths.length > 0 || videos.length > 0;
      const expanded = expandable && !collapsedItems.has(key);
      rows.push({
        kind: "item",
        key,
        depth,
        item,
        videos,
        expandable,
        expanded,
      });
      if (expanded) {
        for (const videoPath of videos) {
          rows.push({
            kind: "source",
            key: `${key}:vid:${videoPath}`,
            depth: depth + 1,
            path: videoPath,
            action: "ignored-video",
          });
        }
        for (const srcPath of nestedPaths) {
          rows.push({
            kind: "source",
            key: `${key}:src:${srcPath}`,
            depth: depth + 1,
            path: srcPath,
            action: item.kind === "merged" ? "removed" : "source",
          });
        }
      }
    }
  }

  const alreadyWrapped =
    rootName &&
    root.items.length === 0 &&
    root.unmatchedVideos.length === 0 &&
    root.children.length === 1 &&
    root.children[0].name === rootName;

  if (rootName && !alreadyWrapped) {
    const collapsed = collapsedFolders.has("");
    rows.push({
      kind: "folder",
      key: "folder:",
      depth: 0,
      node: { ...root, name: rootName },
      collapsed,
    });
    if (!collapsed) {
      walk(root, 1);
    }
  } else {
    walk(root, 0);
  }
  return rows;
}

export function getScriptSpeedBadge(script: Funscript): {
  avgSpeed: number;
  color: string;
} {
  const avgSpeed = Math.round(actionsAverageSpeed(script.actions));
  return { avgSpeed, color: speedToHexCached(avgSpeed) };
}

export function buildWaveformBgUrl(script: Funscript): string {
  const actions = script.actions;
  if (actions.length < 2) return "";
  const duration = actions[actions.length - 1].at;
  if (duration <= 0) return "";

  const W = 240;
  const H = 28;
  const pad = 2;
  const yOf = (pos: number) =>
    +(((100 - pos) / 100) * (H - pad * 2) + pad).toFixed(1);

  const byColor = new Map<string, string[]>();
  const addSeg = (color: string, d: string) => {
    const list = byColor.get(color);
    if (list) list.push(d);
    else byColor.set(color, [d]);
  };

  // Sample speed heatmap stops across ~24 slices
  const stopCount = 24;
  const sliceSpeed = new Float64Array(stopCount);
  const sliceWeight = new Float64Array(stopCount);

  if (actions.length <= W) {
    for (let i = 1; i < actions.length; i++) {
      const a = actions[i - 1];
      const b = actions[i];
      const dt = b.at - a.at;
      if (dt <= 0) continue;
      const speed = absSpeedBetween(a, b);
      const x1 = +((a.at / duration) * W).toFixed(1);
      const x2 = +((b.at / duration) * W).toFixed(1);
      addSeg(
        speedToHexCached(speed),
        `M${x1} ${yOf(a.pos)}L${x2} ${yOf(b.pos)}`,
      );
      const si = Math.min(
        stopCount - 1,
        Math.floor((((a.at + b.at) * 0.5) / duration) * stopCount),
      );
      sliceSpeed[si] += speed * dt;
      sliceWeight[si] += dt;
    }
  } else {
    const minP = new Float32Array(W).fill(101);
    const maxP = new Float32Array(W).fill(-1);
    const spdSum = new Float64Array(W);
    const spdCnt = new Uint32Array(W);
    for (let i = 1; i < actions.length; i++) {
      const a = actions[i - 1];
      const b = actions[i];
      const dt = b.at - a.at;
      if (dt <= 0) continue;
      const speed = absSpeedBetween(a, b);
      const bi = Math.min(W - 1, Math.floor((b.at / duration) * W));
      if (b.pos < minP[bi]) minP[bi] = b.pos;
      if (b.pos > maxP[bi]) maxP[bi] = b.pos;
      if (a.pos < minP[bi]) minP[bi] = a.pos;
      if (a.pos > maxP[bi]) maxP[bi] = a.pos;
      spdSum[bi] += speed;
      spdCnt[bi]++;
      const si = Math.min(
        stopCount - 1,
        Math.floor((((a.at + b.at) * 0.5) / duration) * stopCount),
      );
      sliceSpeed[si] += speed * dt;
      sliceWeight[si] += dt;
    }
    for (let x = 0; x < W; x++) {
      if (spdCnt[x] === 0) continue;
      const color = speedToHexCached(spdSum[x] / spdCnt[x]);
      const y1 = yOf(maxP[x]);
      const y2 = yOf(minP[x]);
      addSeg(
        color,
        `M${x} ${y1}L${x} ${y2 === y1 ? +(y1 + 0.6).toFixed(1) : y2}`,
      );
    }
  }

  if (byColor.size === 0) return "";

  const stops: string[] = [];
  for (let i = 0; i < stopCount; i++) {
    const off = Math.round((i / (stopCount - 1)) * 100);
    const spd = sliceWeight[i] > 0 ? sliceSpeed[i] / sliceWeight[i] : 0;
    const op = spd >= 100 ? "" : ` stop-opacity="${(spd / 100).toFixed(2)}"`;
    stops.push(
      `<stop offset="${off}%" stop-color="${speedToHexCached(spd)}"${op}/>`,
    );
  }

  const paths = Array.from(byColor.entries())
    .map(([c, ds]) => `<path d="${ds.join("")}" stroke="${c}"/>`)
    .join("");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><defs><linearGradient id="g">${stops.join("")}</linearGradient></defs><rect width="${W}" height="${H}" fill="url(#g)" opacity="0.11"/><g fill="none" stroke-width="1.1" stroke-linecap="round" opacity="0.28">${paths}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

export function formatBackupFilename(now = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  return `.funscript-merger-backup-${stamp}.zip`;
}

// --- Browser File System Access & Drop helpers ---

interface DirHandleLike {
  name: string;
  entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  getDirectoryHandle(name: string): Promise<DirHandleLike>;
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FileHandleLike>;
  removeEntry(name: string): Promise<void>;
  queryPermission?(desc?: { mode?: "read" | "readwrite" }): Promise<string>;
  requestPermission?(desc?: { mode?: "read" | "readwrite" }): Promise<string>;
}

interface FileHandleLike {
  getFile(): Promise<File>;
  createWritable(): Promise<{
    write(data: BlobPart): Promise<void>;
    close(): Promise<void>;
  }>;
}

export interface ScanResult {
  files: InputScriptFile[];
  videoPaths: string[];
  dirPaths: string[];
}

export async function readDirectoryHandle(
  root: FileSystemDirectoryHandle,
): Promise<ScanResult> {
  const files: InputScriptFile[] = [];
  const videoPaths: string[] = [];
  const dirPaths: string[] = [];

  async function walk(dir: DirHandleLike, prefix: string) {
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === "directory") {
        if (isIgnoredDirName(name)) continue;
        const sub = `${prefix}${name}/`;
        dirPaths.push(sub);
        await walk(handle as unknown as DirHandleLike, sub);
      } else if (handle.kind === "file") {
        const relPath = `${prefix}${name}`;
        if (isFunscriptPath(relPath)) {
          const file = await (handle as unknown as FileHandleLike).getFile();
          files.push({ path: relPath, text: await file.text() });
        } else if (isVideoPath(relPath)) {
          videoPaths.push(relPath);
        }
      }
    }
  }

  await walk(root as unknown as DirHandleLike, "");
  return { files, videoPaths, dirPaths };
}

async function resolveParentDir(
  root: DirHandleLike,
  relPath: string,
): Promise<{ dir: DirHandleLike; name: string }> {
  const parts = normalizePath(relPath).split("/");
  const name = parts.pop()!;
  let current = root;
  for (const segment of parts) {
    current = await current.getDirectoryHandle(segment);
  }
  return { dir: current, name };
}

async function writeFile(
  root: DirHandleLike,
  relPath: string,
  data: BlobPart,
): Promise<void> {
  const { dir, name } = await resolveParentDir(root, relPath);
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(data);
  await writable.close();
}

export async function getDroppedDirectoryHandle(
  dt: DataTransfer,
): Promise<FileSystemDirectoryHandle | null> {
  const items = Array.from(dt.items ?? []);
  if (items.length !== 1) return null;
  const item = items[0] as DataTransferItem & {
    getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
  };
  if (typeof item.getAsFileSystemHandle !== "function") return null;
  try {
    const handle = await item.getAsFileSystemHandle();
    if (handle && handle.kind === "directory") {
      return handle as FileSystemDirectoryHandle;
    }
  } catch {
    return null;
  }
  return null;
}

export async function applyPlanInPlace(
  root: FileSystemDirectoryHandle,
  files: InputScriptFile[],
  plan: MergePlan,
  options: {
    version: OutputVersion;
    createBackup: boolean;
    onProgress?: (done: number, total: number) => void;
  },
): Promise<{ backupName: string | null; written: number; removed: number }> {
  const rootDir = root as unknown as DirHandleLike;
  if (typeof rootDir.queryPermission === "function") {
    const perm = await rootDir.queryPermission({ mode: "readwrite" });
    if (perm !== "granted" && typeof rootDir.requestPermission === "function") {
      const next = await rootDir.requestPermission({ mode: "readwrite" });
      if (next !== "granted") {
        throw new Error("Write permission was denied for this folder.");
      }
    }
  }
  let backupName: string | null = null;

  const total = plan.merged.length + plan.reformatted.length;
  if (options.createBackup && total > 0) {
    backupName = formatBackupFilename();
    const backupBytes = await buildBackupZip(files, plan);
    await writeFile(rootDir, backupName, new Uint8Array(backupBytes));
  }

  let written = 0;
  let removed = 0;

  for (const group of plan.merged) {
    const content = group.script.toJsonText({ version: options.version });
    await writeFile(rootDir, group.outputPath, content);
    written++;

    for (const oldPath of group.removedPaths) {
      const target = await resolveParentDir(rootDir, oldPath);
      await target.dir.removeEntry(target.name);
      removed++;
    }

    options.onProgress?.(written, total);
  }

  for (const group of plan.reformatted) {
    await writeFile(rootDir, group.outputPath, group.formattedText);
    written++;
    options.onProgress?.(written, total);
  }

  return { backupName, written, removed };
}
