import { Funscript } from "../../src/index.ts";
import { toSvgElement } from "../../src/rendering/svg.ts";
import { axisToNameMap } from "../../src/utils/converter.ts";

export const axes = [
  "stroke",
  "surge",
  "sway",
  "twist",
  "roll",
  "pitch",
  "suck",
];
const canonical = (axis) => axisToNameMap[axis] ?? axis;

export function parseScript(text, name) {
  const json = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!json || typeof json !== "object" || Array.isArray(json))
    throw new Error("Expected a funscript JSON object.");
  if (!Array.isArray(json.actions) && !json.channels && !json.axes)
    throw new Error("No actions, channels, or axes found.");
  function validate(part, label) {
    if (part.actions !== undefined) {
      if (!Array.isArray(part.actions))
        throw new Error(`${label}: actions must be an array.`);
      let last = -1;
      for (const [i, action] of part.actions.entries()) {
        if (
          !action ||
          !Number.isFinite(action.at) ||
          action.at < 0 ||
          !Number.isFinite(action.pos) ||
          action.pos < 0 ||
          action.pos > 100
        )
          throw new Error(
            `${label}: action ${i + 1} needs a nonnegative time and a position from 0 to 100.`,
          );
        if (action.at < last)
          throw new Error(`${label}: actions must be ordered by time.`);
        last = action.at;
      }
    }
  }
  validate(json, "Stroke");
  if (json.axes !== undefined && !Array.isArray(json.axes))
    throw new Error("Axes must be an array.");
  if (
    json.channels !== undefined &&
    (!json.channels ||
      typeof json.channels !== "object" ||
      Array.isArray(json.channels))
  )
    throw new Error("Channels must be an object.");
  for (const [axis, part] of Object.entries(json.channels ?? {})) {
    if (!part || !Array.isArray(part.actions))
      throw new Error(`${axis}: missing actions array.`);
    validate(part, axis);
  }
  for (const part of json.axes ?? []) {
    if (!part?.id || !Array.isArray(part.actions))
      throw new Error("Each axis needs an id and actions array.");
    validate(part, part.id);
  }
  if (
    json.metadata?.duration !== undefined &&
    (!Number.isFinite(json.metadata.duration) || json.metadata.duration < 0)
  )
    throw new Error("Metadata duration must be a nonnegative number.");
  const script = new Funscript(json, {
    file: name.replace(/\.(json|funscript)$/i, ".funscript"),
  });
  return {
    id: crypto.randomUUID(),
    name,
    group: script.file.dir + script.file.title,
    axis: canonical(script.channel || "stroke"),
    script,
    enabled: true,
  };
}

export function makePreview(
  script,
  showChapters = true,
  height = 72,
  showChapterNames = true,
) {
  if (showChapters && !showChapterNames) {
    script = script.clone();
    for (const chapter of script.metadata.chapters) chapter.name = "";
  }
  return toSvgElement(script, {
    width: 960,
    height,
    title: script.file?.title || "Untitled",
    showChapters,
    durationMs: Math.max(
      1000,
      script.duration * 1000,
      script.actionsDuraction * 1000,
    ),
    titleSeparateLine: false,
  });
}

export function buildOutputs(
  entries,
  {
    missingStroke = "error",
    version = "auto",
    showChapters = true,
    showChapterNames = true,
  } = {},
) {
  const groups = new Map();
  for (const entry of entries.filter((e) => e.enabled)) {
    const name = entry.group.trim();
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(entry);
  }
  const outputs = [],
    errors = [];
  for (const [group, sources] of groups) {
    try {
      if (!group) throw new Error("Enter an output group name.");
      if (
        group.split(/[\\/]/).some((p) => p === ".." || p === ".") ||
        /[<>:"|?*]/.test(group)
      )
        throw new Error(
          "Use a group name without reserved filename characters or parent paths.",
        );
      if (
        sources.length > 1 &&
        sources.some(
          (e) =>
            e.script.actions.length &&
            e.script.listChannels.some(
              (c) => canonical(c.channel) === "stroke",
            ),
        )
      )
        throw new Error(
          "A file contains both fallback stroke actions and a separate stroke channel. Keep it in its own group to preserve both.",
        );
      const channels = [];
      for (const entry of sources) {
        const root = entry.script;
        const rootJson = root.toJSON({ version: "2.0" });
        const add = (part, axis) => {
          axis = canonical(axis);
          if (!axes.includes(axis))
            throw new Error(`Unsupported axis: ${axis}`);
          const partJson = part.toJSON({ version: "2.0" });
          channels.push(
            new Funscript(
              {
                ...rootJson,
                ...partJson,
                metadata: { ...rootJson.metadata, ...partJson.metadata },
                axes: undefined,
                channels: undefined,
                channel: undefined,
              },
              {
                file: `__workbench__${axis === "stroke" ? "" : `.${axis}`}.funscript`,
                channel: axis === "stroke" ? "" : axis,
              },
            ),
          );
        };
        if (!root.listChannels.length) add(root, entry.axis);
        else {
          if (
            root.actions.length &&
            !root.listChannels.some((c) => canonical(c.channel) === "stroke")
          )
            add(root, "stroke");
          for (const child of root.listChannels) add(child, child.channel);
        }
      }
      const seen = new Set();
      for (const channel of channels) {
        const axis = channel.channel || "stroke";
        if (seen.has(axis))
          throw new Error(
            `Two files supply ${axis}. Remove one of the conflicting files.`,
          );
        seen.add(axis);
      }
      if (!channels.length) throw new Error("No channels to merge.");
      if (missingStroke === "error" && !seen.has("stroke"))
        throw new Error(
          "Missing stroke script. Add one or choose “Create empty stroke”.",
        );
      const preserveMulti =
        sources.length === 1 && sources[0].script.listChannels.length;
      const merged = preserveMulti
        ? [
            new Funscript(sources[0].script.toJSON({ version: "2.0" }), {
              channel: "",
            }),
          ]
        : Funscript.mergeMultiAxis(channels, {
            missingStroke,
            combineSingleSecondaryChannel: missingStroke === "empty-base",
          });
      for (const script of merged) {
        script.metadata.duration = Math.max(
          script.duration,
          script.actionsDuraction,
          ...script.listChannels.map((c) => c.duration),
        );
        const filename = `${group}${script.channel ? `.${script.channel}` : ""}.funscript`;
        script.file = new Funscript.File(filename);
        const lastSlash = Math.max(
          group.lastIndexOf("/"),
          group.lastIndexOf("\\"),
        );
        script.file.title = group.slice(lastSlash + 1);
        script.file.dir = group.slice(0, lastSlash + 1);
        script.file.channel = script.channel || "";
        const exportVersion =
          version === "auto"
            ? script.listChannels.length
              ? "2.0"
              : "1.0"
            : version;
        outputs.push({
          filename,
          script,
          text: script.toJsonText({ version: exportVersion }),
          svg: makePreview(script, showChapters, 72, showChapterNames),
          sources: sources.map((e) => e.name),
        });
      }
    } catch (error) {
      errors.push({ group: group || "Unnamed group", message: error.message });
    }
  }
  const filenames = new Set();
  for (const output of outputs) {
    if (filenames.has(output.filename))
      errors.push({
        group: output.filename,
        message:
          "Duplicate output filename. Rename a group before downloading.",
      });
    filenames.add(output.filename);
  }
  return { outputs, errors };
}

export function describe(script) {
  const channels = script.allChannels.filter((c) => c.actions.length);
  return {
    actions: channels.reduce((n, c) => n + c.actions.length, 0),
    axes: channels.map((c) => canonical(c.channel || "stroke")),
    duration: script.duration,
  };
}
export function formatDuration(seconds) {
  const total = Math.round(seconds || 0);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
export function download(content, name, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name.split(/[\\/]/).pop();
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function exportAxisFiles(output) {
  const root = output.script;
  const base = output.filename.replace(/\.funscript$/i, "");
  const rootJson = root.toJSON({ version: "1.0" });
  return root.allChannels
    .filter(
      (part) =>
        part !== root || part.actions.length || !root.listChannels.length,
    )
    .map((part) => {
      const json = part.toJSON({ version: "1.0" });
      const single = new Funscript({
        ...rootJson,
        ...json,
        metadata: {
          ...rootJson.metadata,
          ...json.metadata,
          duration: root.duration,
        },
        channels: undefined,
        axes: undefined,
      });
      return {
        filename: `${base}${part === root ? "" : `.${canonical(part.channel)}`}.funscript`,
        text: single.toJsonText({ version: "1.0" }),
      };
    });
}

export async function previewPng(svg, scale = 2) {
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(image.naturalWidth * scale);
  canvas.height = Math.round(image.naturalHeight * scale);
  const context = canvas.getContext("2d");
  context.fillStyle = "#f5f6f2";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error("Could not create PNG.")),
      "image/png",
    ),
  );
}
