(() => {
  const { parseScript, buildOutputs, download, previewPng, exportAxisFiles } =
    window.FunscriptPreview;
  const input = document.querySelector("#files");
  const results = document.querySelector("#results");
  const dropzone = document.querySelector(".dropzone");
  const dropLabel = document.querySelector("#drop-label");
  let files = exampleScripts();
  let errors = [];
  let busy = false;
  let rendering = false;
  let showChapters = true;
  let showChapterNames = true;

  function exampleScripts() {
    return ["", "roll", "pitch"].map((axis, index) => {
      const actions = Array.from({ length: 601 }, (_, i) => ({
        at: i * 100,
        pos: Math.round(
          50 + 45 * Math.sin(i / (5 + index * 8) + Math.sin(i / 100) * 2),
        ),
      }));
      const metadata = index
        ? {}
        : {
            title: "Example",
            duration: 60,
            chapters: ["Intro", "Build", "Finish"].map((name, i) => ({
              name,
              startTime: `00:00:${String(i * 20).padStart(2, "0")}.000`,
              endTime: i === 2 ? "00:01:00.000" : `00:00:${(i + 1) * 20}.000`,
            })),
          };
      return {
        ...parseScript(
          JSON.stringify({ actions, metadata }),
          `Example${axis ? `.${axis}` : ""}.funscript`,
        ),
        example: true,
      };
    });
  }

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function render() {
    const result = buildOutputs(files, {
      missingStroke: "empty-base",
      showChapters,
      showChapterNames,
    });
    input.disabled = busy;
    dropLabel.textContent = busy ? "Reading files…" : "Drop scripts or";
    const content = document.createDocumentFragment();
    function alert(message) {
      const node = element("p", message, "error");
      node.setAttribute("role", "alert");
      content.append(node);
    }
    errors.forEach(alert);
    const uploaded = files.filter((file) => !file.example);
    if (uploaded.length) {
      const list = element("ul");
      for (const file of uploaded) {
        const row = element("li");
        const remove = element("button", "Remove");
        remove.disabled = busy;
        remove.setAttribute("aria-label", `Remove ${file.name}`);
        remove.onclick = () => {
          files = files.filter((entry) => entry.id !== file.id);
          render();
        };
        row.append(element("span", file.name), remove);
        list.append(row);
      }
      content.append(list);
    }
    result.errors.forEach((error) => alert(`${error.group}: ${error.message}`));
    if (
      result.outputs.some((output) => output.script.metadata.chapters.length)
    ) {
      const options = element("div", undefined, "chapter-options");
      function checkbox(text, checked, disabled, change) {
        const label = element("label");
        const check = element("input");
        check.type = "checkbox";
        check.checked = checked;
        check.disabled = disabled;
        check.onchange = () => {
          change(check.checked);
          render();
        };
        label.append(check, document.createTextNode(` ${text}`));
        options.append(label);
      }
      checkbox("Show chapters", showChapters, false, (value) => {
        showChapters = value;
      });
      if (
        result.outputs.some((output) =>
          output.script.metadata.chapters.some((chapter) =>
            chapter.name?.trim(),
          ),
        )
      ) {
        checkbox(
          "Show chapter names",
          showChapterNames,
          !showChapters,
          (value) => {
            showChapterNames = value;
          },
        );
      }
      content.append(options);
    }
    for (const output of result.outputs) {
      const article = element("article");
      const image = element("img");
      image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(output.svg)}`;
      image.alt = `Preview of ${output.filename}`;
      const buttons = element("div", undefined, "downloads");
      function button(text, action, muted = false, disabled = false) {
        const node = element("button", text, muted ? "muted" : "");
        node.disabled = busy || result.errors.length > 0 || disabled;
        node.onclick = action;
        buttons.append(node);
      }
      button("Funscript v2 (recommended)", () =>
        download(
          output.script.toJsonText({ version: "2.0" }),
          output.filename,
          "application/json",
        ),
      );
      button(
        rendering ? "Rendering…" : "PNG preview (recommended)",
        () => downloadPng(output),
        false,
        rendering,
      );
      button(
        "Funscript v1.0 files",
        () => {
          for (const file of exportAxisFiles(output))
            download(file.text, file.filename, "application/json");
        },
        true,
      );
      button(
        "Funscript v1.1 (deprecated)",
        () =>
          download(
            output.script.toJsonText({ version: "1.1" }),
            output.filename,
            "application/json",
          ),
        true,
      );
      button(
        "SVG preview",
        () =>
          download(
            output.svg,
            output.filename.replace(/\.funscript$/i, ".svg"),
            "image/svg+xml",
          ),
        true,
      );
      article.append(element("h2", output.filename), image, buttons);
      content.append(article);
    }
    results.replaceChildren(content);
  }

  async function addFiles(selected) {
    if (busy) return;
    const selectedFiles = Array.from(selected);
    if (!selectedFiles.length) return;
    files = files.filter((file) => !file.example);
    busy = true;
    errors = [];
    render();
    try {
      for (const file of selectedFiles) {
        try {
          if (!/\.(funscript|json)$/i.test(file.name))
            throw new Error("Expected a .funscript or .json file.");
          if (files.some((entry) => entry.name === file.name))
            throw new Error(
              "Already added. Remove the existing file to replace it.",
            );
          files.push(parseScript(await file.text(), file.name));
        } catch (error) {
          errors.push(`${file.name}: ${error.message}`);
        }
      }
    } finally {
      busy = false;
      input.value = "";
      render();
    }
  }

  async function downloadPng(output) {
    rendering = true;
    render();
    try {
      download(
        await previewPng(output.svg),
        output.filename.replace(/\.funscript$/i, ".png"),
        "image/png",
      );
    } catch (error) {
      errors = [`PNG export failed: ${error.message}`];
    } finally {
      rendering = false;
      render();
    }
  }

  input.addEventListener("change", () => addFiles(input.files));
  document.addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    dropzone.classList.add("dragging");
  });
  document.addEventListener("dragleave", (event) => {
    if (!event.relatedTarget) dropzone.classList.remove("dragging");
  });
  document.addEventListener("drop", (event) => {
    dropzone.classList.remove("dragging");
    if (!event.dataTransfer?.files.length) return;
    event.preventDefault();
    addFiles(event.dataTransfer.files);
  });
  render();
})();
