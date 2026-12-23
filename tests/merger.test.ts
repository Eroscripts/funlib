import { describe, expect, it } from "bun:test";
import { Funscript } from "../src/index";
import {
  applyPlanInPlace,
  buildBackupZip,
  buildFileTree,
  buildMergePlan,
  flattenFileTree,
  isIgnoredDirName,
  isVideoPath,
  itemKey,
  canonicalizeFunscriptPath,
  isFunscriptPath,
  normalizePath,
  type InputScriptFile,
} from "../tools/funscript-merger/merger";

const sampleScript = (pos: number) =>
  new Funscript({
    actions: [
      { at: 0, pos },
      { at: 500, pos: 100 - pos },
    ],
  }).toJsonText({ version: "1.0" });

async function readZipEntries(bytes: Uint8Array): Promise<Map<string, string>> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  let eocd = bytes.byteLength - 22;
  while (eocd >= 0 && view.getUint32(eocd, true) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("Invalid ZIP: missing EOCD");

  const entryCount = view.getUint16(eocd + 10, true);
  let cdOffset = view.getUint32(eocd + 16, true);
  const out = new Map<string, string>();

  for (let i = 0; i < entryCount; i++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) {
      throw new Error("Invalid ZIP: bad central directory header");
    }
    const method = view.getUint16(cdOffset + 10, true);
    const compressedSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localOffset = view.getUint32(cdOffset + 42, true);
    const name = decoder.decode(
      bytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen),
    );
    cdOffset += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;

    const lfhNameLen = view.getUint16(localOffset + 26, true);
    const lfhExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + lfhNameLen + lfhExtraLen;
    const raw = bytes.subarray(dataStart, dataStart + compressedSize);
    if (method === 0) {
      out.set(name, decoder.decode(raw));
    } else if (method === 8) {
      const text = await new Response(
        new Blob([new Uint8Array(raw)])
          .stream()
          .pipeThrough(new DecompressionStream("deflate-raw")),
      ).text();
      out.set(name, text);
    } else {
      throw new Error(`Unsupported ZIP compression method: ${method}`);
    }
  }
  return out;
}

describe("funscript-merger", () => {
  it("merges multi-axis groups per folder and title without cross-folder collisions", async () => {
    const files: InputScriptFile[] = [
      { path: "Pack A/Norma (Exciting).funscript", text: sampleScript(10) },
      {
        path: "Pack A/Norma (Exciting).pitch.funscript",
        text: sampleScript(20),
      },
      {
        path: "Pack A/Norma (Exciting).roll.funscript",
        text: sampleScript(30),
      },
      { path: "Pack A/Norma (Medium).funscript", text: sampleScript(40) },
      { path: "Pack A/Norma (Medium).surge.funscript", text: sampleScript(50) },
      { path: "Pack B/Norma (Exciting).funscript", text: sampleScript(60) },
      {
        path: "Pack B/Norma (Exciting).sway.funscript",
        text: sampleScript(70),
      },
      { path: "Pack B/Standalone.funscript", text: sampleScript(80) },
    ];

    const plan = buildMergePlan(files, { missingStroke: "error" });
    expect(plan.errors).toHaveLength(0);
    expect(plan.merged).toHaveLength(3);
    expect(plan.untouched).toHaveLength(1);
    expect(plan.totalInputFiles).toBe(8);
    expect(plan.totalOutputFiles).toBe(4);
    expect(plan.filesSaved).toBe(4);

    // Check v1.1 and v2.0 serialization on merged script
    const mergedExciting = plan.merged.find(
      (g) => g.outputPath === "Pack A/Norma (Exciting).funscript",
    )!;
    const merged11 = JSON.parse(
      mergedExciting.script.toJsonText({ version: "1.1" }),
    ) as { version: string; axes: { id: string }[] };
    expect(merged11.version).toBe("1.1");
    expect(merged11.axes.map((a) => a.id).sort()).toEqual(["R1", "R2"]);

    const merged20 = JSON.parse(
      mergedExciting.script.toJsonText({ version: "2.0" }),
    ) as { version: string; channels: Record<string, unknown> };
    expect(merged20.version).toBe("2.0");
    expect(Object.keys(merged20.channels).sort()).toEqual(["pitch", "roll"]);

    // Backup ZIP preserves nested directory paths and only backs up touched files
    const backupBytes = await buildBackupZip(files, plan);
    const backupZip = await readZipEntries(backupBytes);
    expect(Array.from(backupZip.keys()).sort()).toEqual([
      "Pack A/Norma (Exciting).funscript",
      "Pack A/Norma (Exciting).pitch.funscript",
      "Pack A/Norma (Exciting).roll.funscript",
      "Pack A/Norma (Medium).funscript",
      "Pack A/Norma (Medium).surge.funscript",
      "Pack B/Norma (Exciting).funscript",
      "Pack B/Norma (Exciting).sway.funscript",
    ]);
  });

  it("handles missingStroke modes and isolates malformed JSON", () => {
    const files: InputScriptFile[] = [
      { path: "NoBase.pitch.funscript", text: sampleScript(20) },
      { path: "NoBase.roll.funscript", text: sampleScript(30) },
      { path: "Broken.funscript", text: "{ not json" },
    ];

    const errPlan = buildMergePlan(files, { missingStroke: "error" });
    expect(errPlan.errors).toHaveLength(2);
    expect(errPlan.merged).toHaveLength(0);

    const leavePlan = buildMergePlan(files, { missingStroke: "leave" });
    expect(leavePlan.errors).toHaveLength(1);
    expect(leavePlan.untouched).toHaveLength(1);
    expect(leavePlan.untouched[0].reason).toBe("missing-stroke-left");

    const emptyPlan = buildMergePlan(files, { missingStroke: "empty-base" });
    expect(emptyPlan.errors).toHaveLength(1);
    expect(emptyPlan.merged).toHaveLength(1);
    expect(emptyPlan.merged[0].outputPath).toBe("NoBase.funscript");
  });

  it("applies plan in-place with backup and only removes secondary axis files", async () => {
    const files: InputScriptFile[] = [
      { path: "Sub/Clip.funscript", text: sampleScript(10) },
      { path: "Sub/Clip.pitch.funscript", text: sampleScript(20) },
      { path: "Sub/Keep.funscript", text: sampleScript(30) },
    ];
    const plan = buildMergePlan(files, { missingStroke: "error" });

    // Minimal in-memory FileSystemDirectoryHandle mock
    const store = new Map<string, string | Uint8Array>([
      ["Sub/Clip.funscript", files[0].text],
      ["Sub/Clip.pitch.funscript", files[1].text],
      ["Sub/Keep.funscript", files[2].text],
      ["Sub/Clip.mp4", "video-bytes"],
    ]);

    function makeDir(prefix: string): FileSystemDirectoryHandle {
      return {
        name: prefix,
        async getDirectoryHandle(name: string) {
          return makeDir(`${prefix}${name}/`);
        },
        async getFileHandle(name: string) {
          const full = `${prefix}${name}`;
          return {
            async createWritable() {
              let buf: string | Uint8Array = "";
              return {
                async write(data: string | Uint8Array) {
                  buf = data;
                },
                async close() {
                  store.set(full, buf);
                },
              };
            },
          };
        },
        async removeEntry(name: string) {
          store.delete(`${prefix}${name}`);
        },
      } as unknown as FileSystemDirectoryHandle;
    }

    const res = await applyPlanInPlace(makeDir(""), files, plan, {
      version: "1.1",
      createBackup: true,
    });

    expect(res.written).toBe(1);
    expect(res.removed).toBe(1);
    expect(res.backupName).toMatch(/^\.funscript-merger-backup-.*\.zip$/);
    expect(store.has(res.backupName!)).toBe(true);
    expect(store.has("Sub/Clip.pitch.funscript")).toBe(false);
    expect(store.has("Sub/Keep.funscript")).toBe(true);
    expect(store.has("Sub/Clip.mp4")).toBe(true);

    const written = JSON.parse(store.get("Sub/Clip.funscript") as string) as {
      version: string;
      axes: unknown[];
    };
    expect(written.version).toBe("1.1");
    expect(written.axes).toHaveLength(1);
  });

  it("blocks empty-base merge from overwriting an existing already-multi-axis script", () => {
    const multiAxis20 = new Funscript({
      actions: [{ at: 0, pos: 50 }],
      channels: { pitch: { actions: [{ at: 0, pos: 20 }] } },
    }).toJsonText({ version: "2.0" });
    const files: InputScriptFile[] = [
      { path: "Video.funscript", text: multiAxis20 },
      { path: "Video.roll.funscript", text: sampleScript(30) },
      { path: "Video.twist.funscript", text: sampleScript(40) },
    ];

    const plan = buildMergePlan(files, {
      missingStroke: "empty-base",
      version: "2.0",
    });
    expect(plan.merged).toHaveLength(0);
    expect(plan.untouched).toHaveLength(1);
    expect(plan.untouched[0].reason).toBe("already-multi-axis");
    expect(plan.errors).toHaveLength(1);
    expect(plan.errors[0].message).toContain("collides");
  });

  it("handles case-insensitive .FUNSCRIPT and axis extensions while preserving real paths", async () => {
    const files: InputScriptFile[] = [
      { path: "Pack/Demo.FUNSCRIPT", text: sampleScript(10) },
      { path: "Pack/Demo.Pitch.FUNSCRIPT", text: sampleScript(20) },
      { path: "Pack/Demo.ROLL.funscript", text: sampleScript(30) },
    ];

    const plan = buildMergePlan(files, { missingStroke: "error" });
    expect(plan.errors).toHaveLength(0);
    expect(plan.merged).toHaveLength(1);
    expect(plan.merged[0].outputPath).toBe("Pack/Demo.FUNSCRIPT");
    expect(plan.merged[0].removedPaths).toEqual([
      "Pack/Demo.Pitch.FUNSCRIPT",
      "Pack/Demo.ROLL.funscript",
    ]);

    const backupZip = await readZipEntries(await buildBackupZip(files, plan));
    expect(Array.from(backupZip.keys()).sort()).toEqual([
      "Pack/Demo.FUNSCRIPT",
      "Pack/Demo.Pitch.FUNSCRIPT",
      "Pack/Demo.ROLL.funscript",
    ]);
  });

  it("handles non-object JSON, single orphaned secondary axis, and path helpers", async () => {
    expect(normalizePath("\\A\\B\\c.funscript")).toBe("A/B/c.funscript");
    expect(isFunscriptPath("foo.FUNSCRIPT")).toBe(true);
    expect(isFunscriptPath("foo.mp4")).toBe(false);
    expect(canonicalizeFunscriptPath("Dir/Clip.Pitch.FUNSCRIPT")).toBe(
      "Dir/Clip.pitch.funscript",
    );

    const files: InputScriptFile[] = [
      { path: "Array.funscript", text: "[]" },
      { path: "Null.funscript", text: "null" },
      {
        path: "Orphan.pitch.funscript",
        text: new Funscript(
          {
            actions: [
              { at: 0, pos: 25 },
              { at: 500, pos: 75 },
            ],
          },
          { file: "Orphan.pitch.funscript" },
        ).toJsonText({ version: "1.0" }),
      },
    ];
    const plan = buildMergePlan(files, { missingStroke: "error" });
    expect(plan.errors).toHaveLength(2);
    expect(plan.untouched).toHaveLength(1);
    expect(plan.untouched[0].reason).toBe("standalone");
    expect(plan.untouched[0].axes).toEqual(["pitch"]);
  });

  it("supports createBackup: false and onProgress in applyPlanInPlace", async () => {
    const files: InputScriptFile[] = [
      { path: "A.pitch.funscript", text: sampleScript(20) },
      { path: "A.roll.funscript", text: sampleScript(30) },
    ];
    const plan = buildMergePlan(files, { missingStroke: "empty-base" });
    const store = new Map<string, string | Uint8Array>([
      ["A.pitch.funscript", files[0].text],
      ["A.roll.funscript", files[1].text],
    ]);
    const progress: [number, number][] = [];

    const root = {
      name: "",
      async getFileHandle(name: string) {
        return {
          async createWritable() {
            let buf: string | Uint8Array = "";
            return {
              async write(data: string | Uint8Array) {
                buf = data;
              },
              async close() {
                store.set(name, buf);
              },
            };
          },
        };
      },
      async removeEntry(name: string) {
        store.delete(name);
      },
    } as unknown as FileSystemDirectoryHandle;

    const res = await applyPlanInPlace(root, files, plan, {
      version: "2.0",
      createBackup: false,
      onProgress(done, total) {
        progress.push([done, total]);
      },
    });

    expect(res.backupName).toBeNull();
    expect(res.written).toBe(1);
    expect(res.removed).toBe(2);
    expect(progress).toEqual([[1, 1]]);
    expect(Array.from(store.keys())).toEqual(["A.funscript"]);
  });

  it("builds a nested file tree with VS Code file nesting and grouped ignored videos", () => {
    expect(isIgnoredDirName("node_modules")).toBe(true);
    expect(isIgnoredDirName(".git")).toBe(true);
    expect(isIgnoredDirName("Pack A")).toBe(false);
    expect(isVideoPath("Norma/Clip.MP4")).toBe(true);
    expect(isVideoPath("Norma/Clip.funscript")).toBe(false);

    const files: InputScriptFile[] = [
      { path: "Pack B/Nested/Demo.funscript", text: sampleScript(10) },
      { path: "Pack B/Nested/Demo.pitch.funscript", text: sampleScript(20) },
      { path: "Pack B/Nested/Demo.roll.funscript", text: sampleScript(30) },
      { path: "Pack B/Nested/Standalone.funscript", text: sampleScript(40) },
    ];
    const plan = buildMergePlan(files, { missingStroke: "error" });
    const tree = buildFileTree(
      plan.items,
      ["Pack B/Nested/Demo.mp4", "Pack B/Nested/Unmatched.mkv"],
      ["EmptyDir/"],
    );
    expect(tree.children.map((c) => c.name)).toEqual(["EmptyDir", "Pack B"]);
    expect(tree.children[0].mergedCount).toBe(0);
    expect(tree.children[0].untouchedCount).toBe(0);

    const expandedRows = flattenFileTree(tree, new Set(), new Set());
    const nestedSources = expandedRows.filter((r) => r.kind === "source");
    expect(nestedSources.map((r) => [r.path, r.action])).toEqual([
      ["Pack B/Nested/Demo.mp4", "ignored-video"],
      ["Pack B/Nested/Demo.pitch.funscript", "removed"],
      ["Pack B/Nested/Demo.roll.funscript", "removed"],
    ]);

    const demoKey = itemKey(plan.merged[0]);
    const collapsedRows = flattenFileTree(
      tree,
      new Set(["EmptyDir/"]),
      new Set([demoKey]),
    );
    expect(collapsedRows.map((r) => `${r.kind}@${r.depth}`)).toEqual([
      "folder@0",
      "folder@0",
      "folder@1",
      "item@2",
      "item@2",
      "video@2",
    ]);
  });

  it("detects unformatted scripts and v1.1 -> v2.0 conversions, and is idempotent after reformat", () => {
    const minified = JSON.stringify({
      version: "1.0",
      actions: [{ at: 0, pos: 50 }],
    });
    const legacy11 = JSON.stringify({
      version: "1.1",
      actions: [{ at: 0, pos: 50 }],
      axes: [{ id: "R2", actions: [{ at: 0, pos: 20 }] }],
    });

    const plan = buildMergePlan(
      [
        { path: "Min.funscript", text: minified },
        { path: "Legacy.funscript", text: legacy11 },
      ],
      { missingStroke: "error", version: "2.0" },
    );
    expect(plan.reformatted).toHaveLength(2);
    expect(plan.reformatted.map((r) => [r.title, r.reason])).toEqual([
      ["Legacy", "version"],
      ["Min", "format"],
    ]);

    // Second pass with formatted outputs should be completely untouched
    const secondPass = buildMergePlan(
      plan.reformatted.map((r) => ({
        path: r.outputPath,
        text: r.formattedText,
      })),
      { missingStroke: "error", version: "2.0" },
    );
    expect(secondPass.reformatted).toHaveLength(0);
    expect(secondPass.untouched).toHaveLength(2);
  });
});
