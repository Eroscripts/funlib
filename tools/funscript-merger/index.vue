<head>
  <title>Funscript Merger</title>
  <meta
    name="description"
    content="Merge multi-axis .funscript folders locally in your browser."
  />
  <meta property="og:type" content="website" />
  <meta
    property="og:url"
    content="https://eroscripts.github.io/funlib/merger/"
  />
  <meta property="og:title" content="Funscript Merger" />
  <meta
    property="og:description"
    content="Merge multi-axis .funscript folders locally in your browser."
  />
  <meta
    property="og:image"
    content="https://eroscripts.github.io/funlib/og-merger.png"
  />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta name="twitter:card" content="summary_large_image" />
</head>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import type { Funscript } from "../../src/index";
import type {
  FolderNode,
  InputScriptFile,
  MergePlan,
  MissingStrokeMode,
  OutputVersion,
  ScanResult,
} from "./merger";
import {
  applyPlanInPlace,
  buildFileTree,
  buildMergePlan,
  buildWaveformBgUrl,
  flattenFileTree,
  getDroppedDirectoryHandle,
  getScriptSpeedBadge,
  itemKey,
  readDirectoryHandle,
} from "./merger";

const supportsDirPicker =
  typeof window !== "undefined" && "showDirectoryPicker" in window;

const files = ref<InputScriptFile[]>([]);
const videoPaths = ref<string[]>([]);
const dirPaths = ref<string[]>([]);
const sourceLabel = ref("");
const dirHandle = ref<FileSystemDirectoryHandle | null>(null);

const version = ref<OutputVersion>("2.0");
const missingStroke = ref<MissingStrokeMode>("error");
const createBackup = ref(true);
const collapsedFolders = ref<Set<string>>(new Set());
const collapsedItems = ref<Set<string>>(new Set());
const excludedItems = ref<Set<string>>(new Set());
const dragActive = ref(false);
const busy = ref(false);
const statusText = ref("");
const errorText = ref("");
const resultBanner = ref("");
const waveformBgs = ref<Record<string, string>>({});
const axisBadges = ref<Record<string, { avgSpeed: number; color: string }>>({});

let bgJobId = 0;
let bgCancel: (() => void) | null = null;

function scheduleIdle(cb: () => void): () => void {
  const ric = (
    window as unknown as {
      requestIdleCallback?: (
        fn: () => void,
        opts?: { timeout: number },
      ) => number;
      cancelIdleCallback?: (id: number) => void;
    }
  ).requestIdleCallback;
  if (typeof ric === "function") {
    const id = ric(cb, { timeout: 120 });
    return () =>
      (
        window as unknown as { cancelIdleCallback?: (id: number) => void }
      ).cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(cb, 24);
  return () => window.clearTimeout(id);
}

onUnmounted(() => {
  bgJobId++;
  bgCancel?.();
});

const plan = computed(() =>
  buildMergePlan(files.value, {
    missingStroke: missingStroke.value,
    version: version.value,
  }),
);

const selectedPlan = computed<MergePlan>(() => {
  const merged = plan.value.merged.filter(
    (g) => !excludedItems.value.has(itemKey(g)),
  );
  const reformatted = plan.value.reformatted.filter(
    (g) => !excludedItems.value.has(itemKey(g)),
  );
  const errors = plan.value.errors.filter(
    (g) => !excludedItems.value.has(itemKey(g)),
  );
  const filesSaved = merged.reduce(
    (sum, g) => sum + (g.sourcePaths.length - 1),
    0,
  );
  return {
    ...plan.value,
    merged,
    reformatted,
    errors,
    filesSaved,
    totalOutputFiles: plan.value.totalInputFiles - filesSaved,
  };
});

const totalChanges = computed(
  () =>
    selectedPlan.value.merged.length + selectedPlan.value.reformatted.length,
);

const hasMissingStroke = computed(
  () =>
    missingStroke.value !== "error" ||
    plan.value.errors.some((e) => e.message.includes("no base script")),
);

const fileTree = computed(() =>
  buildFileTree(plan.value.items, videoPaths.value, dirPaths.value),
);

const visibleRows = computed(() =>
  flattenFileTree(
    fileTree.value,
    collapsedFolders.value,
    collapsedItems.value,
    sourceLabel.value || undefined,
  ),
);

watch(
  plan,
  (nextPlan) => {
    bgJobId++;
    bgCancel?.();
    bgCancel = null;
    waveformBgs.value = {};
    axisBadges.value = {};
    const jobId = bgJobId;

    const queue: {
      key: string;
      badgeKey?: string;
      script: Funscript;
    }[] = [];
    for (const item of nextPlan.items) {
      if (item.kind === "error" || !item.script) continue;
      const key = itemKey(item);
      queue.push({ key, badgeKey: `${key}:0`, script: item.script });
      const channels = item.script.listChannels;
      for (let ci = 0; ci < channels.length; ci++) {
        const ch = channels[ci]!;
        const badgeKey = `${key}:${ci + 1}`;
        let srcKey = "";
        if (item.kind === "merged") {
          const chPath = ch.file?.filePath;
          const match = chPath
            ? item.removedPaths.find(
                (p) => p.toLowerCase() === chPath.toLowerCase(),
              )
            : undefined;
          if (match) srcKey = `${key}:src:${match}`;
        }
        queue.push({ key: srcKey, badgeKey, script: ch });
      }
    }

    let cursor = 0;
    const step = () => {
      if (jobId !== bgJobId || cursor >= queue.length) return;
      const bgBatch: Record<string, string> = {};
      const badgeBatch: Record<string, { avgSpeed: number; color: string }> =
        {};
      const end = Math.min(cursor + 3, queue.length);
      for (; cursor < end; cursor++) {
        const entry = queue[cursor]!;
        if (entry.key) {
          const url = buildWaveformBgUrl(entry.script);
          if (url) bgBatch[entry.key] = url;
        }
        if (entry.badgeKey && entry.script.actions.length >= 2) {
          badgeBatch[entry.badgeKey] = getScriptSpeedBadge(entry.script);
        }
      }
      if (Object.keys(bgBatch).length > 0) {
        waveformBgs.value = { ...waveformBgs.value, ...bgBatch };
      }
      if (Object.keys(badgeBatch).length > 0) {
        axisBadges.value = { ...axisBadges.value, ...badgeBatch };
      }
      if (cursor < queue.length) {
        bgCancel = scheduleIdle(step);
      }
    };

    if (queue.length > 0) {
      bgCancel = scheduleIdle(step);
    }
  },
  { immediate: true },
);

function axisBadgeStyle(itemKeyStr: string, idx: number) {
  const badge = axisBadges.value[`${itemKeyStr}:${idx}`];
  if (!badge) return undefined;
  return {
    backgroundColor: `color-mix(in srgb, ${badge.color} 22%, transparent)`,
    borderColor: `color-mix(in srgb, ${badge.color} 55%, transparent)`,
  };
}

function axisBadgeTitle(itemKeyStr: string, idx: number, axis: string): string {
  const badge = axisBadges.value[`${itemKeyStr}:${idx}`];
  return badge ? `${axis} (${badge.avgSpeed} avg speed)` : axis;
}

function itemRowStyle(depth: number, key: string, hasCheckbox: boolean) {
  const padLeft = depth * 18 + 10;
  const bg = waveformBgs.value[key];
  if (!bg) return { paddingLeft: `${padLeft}px` };
  const bgOffset = padLeft + (hasCheckbox ? 38 : 18);
  return {
    paddingLeft: `${padLeft}px`,
    backgroundImage: bg,
    backgroundPosition: `${bgOffset}px 0`,
    backgroundSize: `calc(100% - ${bgOffset}px) 100%`,
    backgroundRepeat: "no-repeat",
  };
}

function collectUnusedFolderPaths(
  node: FolderNode,
  out: string[] = [],
): string[] {
  for (const child of node.children) {
    if (
      child.mergedCount === 0 &&
      child.reformatCount === 0 &&
      child.errorCount === 0
    ) {
      out.push(child.path);
    } else {
      collectUnusedFolderPaths(child, out);
    }
  }
  return out;
}

const toggleTargets = {
  folders: collapsedFolders,
  items: collapsedItems,
  excluded: excludedItems,
} as const;

function toggleInSet(which: keyof typeof toggleTargets, key: string) {
  const target = toggleTargets[which];
  const next = new Set(target.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  target.value = next;
}

function applyLoadedFolder(
  result: ScanResult,
  handle: FileSystemDirectoryHandle,
) {
  dirHandle.value = handle;
  sourceLabel.value = handle.name;
  files.value = result.files;
  videoPaths.value = result.videoPaths;
  dirPaths.value = result.dirPaths;
  collapsedItems.value = new Set();
  excludedItems.value = new Set();
  collapsedFolders.value = new Set(collectUnusedFolderPaths(fileTree.value));
}

function collectActionableKeys(node: FolderNode, out: string[] = []): string[] {
  for (const child of node.children) {
    collectActionableKeys(child, out);
  }
  for (const item of node.items) {
    if (
      item.kind === "merged" ||
      item.kind === "reformat" ||
      item.kind === "error"
    ) {
      out.push(itemKey(item));
    }
  }
  return out;
}

function folderCheckState(node: FolderNode): "all" | "partial" | "none" {
  const keys = collectActionableKeys(node);
  if (keys.length === 0) return "none";
  let checked = 0;
  for (const k of keys) {
    if (!excludedItems.value.has(k)) checked++;
  }
  if (checked === 0) return "none";
  if (checked === keys.length) return "all";
  return "partial";
}

function toggleFolderChecked(node: FolderNode) {
  const keys = collectActionableKeys(node);
  if (keys.length === 0) return;
  const next = new Set(excludedItems.value);
  const allChecked = keys.every((k) => !next.has(k));
  if (allChecked) {
    for (const k of keys) next.add(k);
  } else {
    for (const k of keys) next.delete(k);
  }
  excludedItems.value = next;
}

function clearAll() {
  files.value = [];
  videoPaths.value = [];
  dirPaths.value = [];
  sourceLabel.value = "";
  dirHandle.value = null;
  statusText.value = "";
  errorText.value = "";
  resultBanner.value = "";
  collapsedFolders.value = new Set();
  collapsedItems.value = new Set();
  excludedItems.value = new Set();
}

async function pickFolder() {
  if (busy.value) return;
  if (!supportsDirPicker) {
    errorText.value = "Open in Chrome or Edge to select a folder.";
    return;
  }
  errorText.value = "";
  resultBanner.value = "";
  try {
    const picker = (
      window as unknown as {
        showDirectoryPicker: (opts?: {
          mode?: "read" | "readwrite";
        }) => Promise<FileSystemDirectoryHandle>;
      }
    ).showDirectoryPicker;
    const handle = await picker({ mode: "read" });
    busy.value = true;
    statusText.value = `Scanning "${handle.name}"…`;
    applyLoadedFolder(await readDirectoryHandle(handle), handle);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") return;
    errorText.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
    statusText.value = "";
  }
}

function onDragOver(event: DragEvent) {
  event.preventDefault();
  dragActive.value = true;
}

function onDragLeave(event: DragEvent) {
  event.preventDefault();
  const current = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (current && related && current.contains(related)) return;
  dragActive.value = false;
}

async function onDrop(event: DragEvent) {
  event.preventDefault();
  dragActive.value = false;
  if (!event.dataTransfer || busy.value) return;
  errorText.value = "";
  resultBanner.value = "";
  busy.value = true;
  statusText.value = "Reading dropped folder…";
  try {
    const droppedHandle = await getDroppedDirectoryHandle(event.dataTransfer);
    if (!droppedHandle) {
      errorText.value = "Drop a folder (Chrome or Edge required).";
      return;
    }
    applyLoadedFolder(await readDirectoryHandle(droppedHandle), droppedHandle);
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
    statusText.value = "";
  }
}

async function applyInPlace() {
  const handle = dirHandle.value;
  if (!handle || busy.value || totalChanges.value === 0) return;
  errorText.value = "";
  resultBanner.value = "";
  busy.value = true;
  statusText.value = createBackup.value
    ? "Creating backup ZIP…"
    : "Writing merged scripts…";
  try {
    const res = await applyPlanInPlace(
      handle,
      files.value,
      selectedPlan.value,
      {
        version: version.value,
        createBackup: createBackup.value,
        onProgress(done, total) {
          statusText.value = `Applying ${done} / ${total}…`;
        },
      },
    );
    const backupNote = res.backupName
      ? ` Backup saved as ${res.backupName}.`
      : "";
    resultBanner.value = `Merged ${res.written} script(s) and removed ${res.removed} secondary axis file(s).${backupNote}`;
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : String(err);
  } finally {
    try {
      statusText.value = "Rescanning folder…";
      const fresh = await readDirectoryHandle(handle);
      files.value = fresh.files;
      videoPaths.value = fresh.videoPaths;
      dirPaths.value = fresh.dirPaths;
    } catch (rescanErr) {
      if (!errorText.value) {
        errorText.value =
          rescanErr instanceof Error ? rescanErr.message : String(rescanErr);
      }
    }
    busy.value = false;
    statusText.value = "";
  }
}

function baseName(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx >= 0 ? path.slice(idx + 1) : path;
}
</script>

<template>
  <main class="mx-auto max-w-5xl px-4 py-8 text-foreground">
    <header class="mb-4 flex items-baseline justify-between gap-2">
      <h1 class="text-xl font-semibold tracking-tight">Funscript Merger</h1>
      <a
        href="https://github.com/Eroscripts/funlib"
        target="_blank"
        rel="noopener"
        class="text-xs text-muted-foreground hover:text-foreground hover:underline"
      >
        funlib
      </a>
    </header>

    <section
      role="button"
      tabindex="0"
      class="cursor-pointer rounded-xl border-2 border-dashed transition-colors"
      :class="[
        dragActive
          ? 'border-primary bg-accent/50'
          : 'border-border bg-card hover:bg-accent/30',
        files.length > 0 ? 'px-4 py-3' : 'px-6 py-10',
      ]"
      @click="pickFolder"
      @keydown.enter.prevent="pickFolder"
      @keydown.space.prevent="pickFolder"
      @dragover="onDragOver"
      @dragleave="onDragLeave"
      @drop="onDrop"
    >
      <div
        v-if="files.length === 0"
        class="flex flex-col items-center gap-2 text-center"
      >
        <span class="i-codicon-folder-opened text-3xl text-muted-foreground" />
        <p class="text-base font-medium">Drop a folder here</p>
        <p class="text-xs text-muted-foreground">
          All files are processed locally.
        </p>
      </div>
      <div v-else class="flex items-center justify-between gap-3">
        <div class="flex items-center gap-2 text-sm">
          <span class="i-codicon-folder-opened text-muted-foreground" />
          <span class="font-medium">{{ sourceLabel }}</span>
          <span class="text-xs text-muted-foreground">
            — drop another folder to replace
          </span>
        </div>
        <button
          type="button"
          class="rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
          :disabled="busy"
          @click.stop="clearAll"
        >
          Clear
        </button>
      </div>
    </section>

    <p
      v-if="statusText"
      class="mt-3 flex items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-sm text-muted-foreground"
    >
      <span class="i-codicon-loading animate-spin" />
      {{ statusText }}
    </p>

    <p
      v-if="errorText"
      role="alert"
      class="mt-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
    >
      {{ errorText }}
    </p>

    <p
      v-if="resultBanner"
      class="mt-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700 dark:text-emerald-300"
    >
      {{ resultBanner }}
    </p>

    <p
      v-if="sourceLabel && files.length === 0 && !busy"
      class="mt-4 rounded-xl border border-border bg-card px-4 py-3 text-sm text-muted-foreground"
    >
      No <code>.funscript</code> files found in
      <span class="font-medium text-foreground">{{ sourceLabel }}</span
      >.
    </p>

    <section
      class="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3"
    >
      <div class="flex flex-wrap items-center gap-4">
        <div
          v-if="files.length > 0"
          class="flex items-baseline gap-1.5 text-base font-semibold"
        >
          <span
            >{{ selectedPlan.totalInputFiles }} →
            {{ selectedPlan.totalOutputFiles }} files</span
          >
          <span
            v-if="selectedPlan.filesSaved > 0"
            class="text-sm font-medium text-emerald-600 dark:text-emerald-400"
          >
            (-{{ selectedPlan.filesSaved }})
          </span>
        </div>

        <label class="flex items-center gap-1.5 text-xs">
          <span class="text-muted-foreground">Format</span>
          <select
            v-model="version"
            class="rounded-md border border-border bg-background px-2 py-1 text-xs"
            :disabled="busy"
          >
            <option value="2.0">v2.0</option>
            <option value="1.1">v1.1 (legacy)</option>
          </select>
        </label>

        <label
          v-if="hasMissingStroke"
          class="flex items-center gap-1.5 text-xs"
        >
          <span class="text-muted-foreground">Missing stroke channel</span>
          <select
            v-model="missingStroke"
            class="rounded-md border border-border bg-background px-2 py-1 text-xs"
            :disabled="busy"
          >
            <option value="error">Warn</option>
            <option value="leave">Skip</option>
            <option value="empty-base">Create empty</option>
          </select>
        </label>
      </div>

      <div class="flex flex-wrap items-center gap-3">
        <label
          v-if="dirHandle || (files.length === 0 && supportsDirPicker)"
          class="flex items-center gap-1.5 text-xs"
          title="Creates a .zip backup of the original files in this folder before modifying them"
        >
          <input v-model="createBackup" type="checkbox" :disabled="busy" />
          <span>Backup originals (.zip)</span>
        </label>
        <button
          v-if="dirHandle || (files.length === 0 && supportsDirPicker)"
          type="button"
          class="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
          :disabled="
            busy ||
            !dirHandle ||
            totalChanges === 0 ||
            selectedPlan.errors.length > 0
          "
          :title="
            selectedPlan.errors.length > 0
              ? 'Resolve or uncheck errored scripts first'
              : ''
          "
          @click="applyInPlace"
        >
          <span class="i-codicon-check-all" />
          Merge in place{{ files.length > 0 ? ` (${totalChanges})` : "" }}
        </button>
        <span v-else class="text-xs text-muted-foreground">
          Open in Chrome or Edge to merge in place
        </span>
      </div>
    </section>

    <template v-if="files.length > 0">
      <div
        class="mt-3 overflow-hidden rounded-xl border border-border bg-card font-sans text-sm"
      >
        <ul class="select-none py-1">
          <li v-for="row in visibleRows" :key="row.key">
            <!-- Folder row -->
            <div
              v-if="row.kind === 'folder'"
              class="flex w-full cursor-pointer items-center gap-1.5 py-1 pr-3 text-left hover:bg-accent/60"
              :style="{ paddingLeft: `${row.depth * 18 + 10}px` }"
              @click="toggleInSet('folders', row.node.path)"
            >
              <span
                class="shrink-0 text-xs text-muted-foreground"
                :class="
                  row.collapsed
                    ? 'i-codicon-chevron-right'
                    : 'i-codicon-chevron-down'
                "
              />
              <input
                v-if="
                  row.node.mergedCount +
                    row.node.reformatCount +
                    row.node.errorCount >
                  0
                "
                type="checkbox"
                class="shrink-0 cursor-pointer"
                :checked="folderCheckState(row.node) === 'all'"
                :indeterminate="folderCheckState(row.node) === 'partial'"
                @click.stop="toggleFolderChecked(row.node)"
              />
              <span
                class="shrink-0 text-muted-foreground"
                :class="
                  row.collapsed ? 'i-codicon-folder' : 'i-codicon-folder-opened'
                "
              />
              <span class="truncate font-medium">{{ row.node.name }}</span>
              <span
                class="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground"
              >
                <span
                  v-if="
                    row.node.mergedCount === 0 &&
                    row.node.reformatCount === 0 &&
                    row.node.untouchedCount === 0 &&
                    row.node.errorCount === 0
                  "
                  class="rounded bg-muted px-1.5 py-0.2 text-xs text-muted-foreground"
                >
                  no scripts
                </span>
                <span
                  v-if="row.node.filesSaved > 0"
                  class="text-emerald-600 dark:text-emerald-400"
                >
                  -{{ row.node.filesSaved }}
                </span>
                <span
                  v-if="row.node.reformatCount > 0"
                  class="text-amber-600 dark:text-amber-400"
                >
                  {{ row.node.reformatCount }} format
                </span>
                <span v-if="row.node.errorCount > 0" class="text-destructive">
                  {{ row.node.errorCount }} err
                </span>
              </span>
            </div>

            <!-- Standalone unmatched video row -->
            <div
              v-if="row.kind === 'video'"
              class="flex items-center gap-1.5 py-1 pr-3 text-muted-foreground hover:bg-accent/30"
              :style="{ paddingLeft: `${row.depth * 18 + 10}px` }"
            >
              <span class="inline-block w-3 shrink-0" />
              <span class="i-codicon-device-camera-video shrink-0 opacity-75" />
              <span class="truncate">{{ baseName(row.path) }}</span>
            </div>

            <!-- Script item row (VS Code file-nesting parent) -->
            <div v-if="row.kind === 'item'">
              <div
                class="flex items-center gap-1.5 py-1 pr-3"
                :class="[
                  row.expandable
                    ? 'cursor-pointer hover:bg-accent/60'
                    : 'hover:bg-accent/30',
                  excludedItems.has(row.key) ? 'opacity-50' : '',
                ]"
                :style="
                  itemRowStyle(
                    row.depth,
                    row.key,
                    row.item.kind === 'merged' ||
                      row.item.kind === 'reformat' ||
                      row.item.kind === 'error',
                  )
                "
                @click="row.expandable && toggleInSet('items', row.key)"
              >
                <span
                  v-if="row.expandable"
                  class="shrink-0 text-xs text-muted-foreground"
                  :class="
                    row.expanded
                      ? 'i-codicon-chevron-down'
                      : 'i-codicon-chevron-right'
                  "
                />
                <span v-else class="inline-block w-3 shrink-0" />

                <input
                  v-if="
                    row.item.kind === 'merged' ||
                    row.item.kind === 'reformat' ||
                    row.item.kind === 'error'
                  "
                  type="checkbox"
                  class="shrink-0 cursor-pointer"
                  :checked="!excludedItems.has(row.key)"
                  @click.stop="toggleInSet('excluded', row.key)"
                />

                <span
                  class="shrink-0"
                  :class="
                    row.item.kind === 'error'
                      ? 'i-codicon-error text-destructive'
                      : row.item.kind === 'merged'
                        ? 'i-codicon-file-code text-emerald-600 dark:text-emerald-400'
                        : row.item.kind === 'reformat'
                          ? 'i-codicon-file-code text-amber-600 dark:text-amber-400'
                          : 'i-codicon-file text-muted-foreground'
                  "
                />

                <span class="truncate">
                  {{
                    row.item.kind === "merged"
                      ? baseName(row.item.outputPath)
                      : row.item.sourcePaths.length === 1
                        ? baseName(row.item.sourcePaths[0]!)
                        : row.item.title
                  }}
                </span>

                <span
                  v-if="row.item.kind === 'merged'"
                  class="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.2 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                >
                  {{ row.item.sourcePaths.length }} → 1
                </span>
                <span
                  v-else-if="row.item.kind === 'reformat'"
                  class="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.2 text-xs font-medium text-amber-700 dark:text-amber-300"
                >
                  {{
                    row.item.reason === "version"
                      ? `v${row.item.fromVersion} → v${row.item.toVersion}`
                      : "format"
                  }}
                </span>
                <span
                  v-else-if="row.item.kind === 'error'"
                  class="shrink-0 rounded bg-destructive/15 px-1.5 py-0.2 text-xs font-medium text-destructive"
                >
                  error
                </span>
                <span
                  v-else-if="row.item.reason !== 'standalone'"
                  class="shrink-0 rounded bg-muted px-1.5 py-0.2 text-xs text-muted-foreground"
                >
                  {{
                    row.item.reason === "already-multi-axis"
                      ? "multi-axis"
                      : "unmerged"
                  }}
                </span>
                <span
                  v-for="vid in row.videos"
                  :key="vid"
                  class="inline-flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.2 text-xs text-muted-foreground"
                  :title="`${baseName(vid)} (video kept as-is)`"
                >
                  <span class="i-codicon-device-camera-video text-[11px]" />
                  {{ vid.slice(vid.lastIndexOf(".")) }}
                </span>

                <div
                  v-if="row.item.kind !== 'error'"
                  class="ml-auto flex shrink-0 items-center gap-1"
                >
                  <span
                    v-for="(axis, idx) in row.item.axes"
                    :key="`${axis}-${idx}`"
                    class="min-w-11 rounded border border-border bg-background px-1 py-0.2 text-center text-xs text-foreground/80"
                    :style="axisBadgeStyle(row.key, idx)"
                    :title="axisBadgeTitle(row.key, idx, axis)"
                  >
                    {{ axis }}
                  </span>
                </div>
              </div>

              <p
                v-if="row.item.kind === 'error'"
                class="pb-1.5 pr-3 text-xs text-destructive"
                :style="{ paddingLeft: `${row.depth * 18 + 34}px` }"
              >
                {{ row.item.message }}
              </p>
            </div>

            <!-- Nested child row (VS Code file-nesting child: secondary axes or grouped video) -->
            <div
              v-if="row.kind === 'source'"
              class="flex items-center gap-1.5 py-0.5 pr-3 text-xs text-muted-foreground"
              :style="{
                paddingLeft: `${row.depth * 18 + 26}px`,
                backgroundImage: waveformBgs[row.key],
                backgroundPosition: `${row.depth * 18 + 26}px 0`,
                backgroundSize: `calc(100% - ${row.depth * 18 + 26}px) 100%`,
                backgroundRepeat: 'no-repeat',
              }"
            >
              <span
                class="shrink-0 opacity-60"
                :class="
                  row.action === 'ignored-video'
                    ? 'i-codicon-device-camera-video'
                    : 'i-codicon-file'
                "
              />
              <span
                class="truncate"
                :class="
                  row.action === 'removed' ? 'line-through opacity-75' : ''
                "
              >
                {{ baseName(row.path) }}
              </span>
            </div>
          </li>
        </ul>
      </div>
    </template>
  </main>
</template>
