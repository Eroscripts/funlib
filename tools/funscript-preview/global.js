import * as core from "../../src/index.ts";
import * as svg from "../../src/rendering/svg.ts";
import * as workbench from "./workbench.js";

window.Fun = { ...core, svg };
window.FunscriptPreview = workbench;
