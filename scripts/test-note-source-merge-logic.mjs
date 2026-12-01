import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { build } from "esbuild";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tempDirs = [];

async function loadBundledModule(relativePath) {
  const tempDir = mkdtempSync(path.join(os.tmpdir(), "sidet-note-source-merge-"));
  tempDirs.push(tempDir);
  const outfile = path.join(tempDir, `${path.basename(relativePath, ".ts")}.mjs`);

  await build({
    entryPoints: [path.join(rootDir, relativePath)],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    logLevel: "silent"
  });

  return import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
}

function noteSource(path, readDepth = "summary", extra = {}) {
  return { title: path, kind: "note", path, readDepth, ...extra };
}

async function main() {
  const module = await loadBundledModule("src/conversations/note-source-merge.ts");
  const { mergeNoteSources, MAX_MESSAGE_NOTE_SOURCES } = module;

  // 同 path 只保留一条；summary 重复不覆盖首条。
  const first = mergeNoteSources(
    [noteSource("a.md", "summary", { snippet: "第一段" })],
    [noteSource("a.md", "summary", { snippet: "第二段" })]
  );
  assert.equal(first.length, 1);
  assert.equal(first[0].snippet, "第一段");

  // read_note 读过同一篇升级为 full，snippet 保留。
  const upgraded = mergeNoteSources(
    [noteSource("a.md", "summary", { snippet: "片段" })],
    [noteSource("a.md", "full")]
  );
  assert.equal(upgraded[0].readDepth, "full");
  assert.equal(upgraded[0].snippet, "片段");
  // 已是 full 时不回退。
  const keepFull = mergeNoteSources(
    [noteSource("a.md", "full")],
    [noteSource("a.md", "summary")]
  );
  assert.equal(keepFull[0].readDepth, "full");

  // 没有 path 的条目不进入合并。
  const noPath = mergeNoteSources([], [{ title: "无路径", kind: "note", readDepth: "summary" }]);
  assert.equal(noPath.length, 0);

  // 全文读过的排在前，其余按首现顺序。
  const ordered = mergeNoteSources(
    [noteSource("1.md"), noteSource("2.md"), noteSource("3.md")],
    [noteSource("2.md", "full")]
  );
  assert.deepEqual(ordered.map((source) => source.path), ["2.md", "1.md", "3.md"]);

  // 超过上界截断，全文读过的条目不会被挤出。
  const many = Array.from({ length: 12 }, (_, index) => noteSource(`n${index}.md`));
  const capped = mergeNoteSources([], many);
  assert.equal(capped.length, MAX_MESSAGE_NOTE_SOURCES);
  const upgradedBeyondCap = mergeNoteSources(many, [noteSource("n11.md", "full")]);
  assert.equal(upgradedBeyondCap[0].path, "n11.md");
  assert.equal(upgradedBeyondCap.length, MAX_MESSAGE_NOTE_SOURCES);

  // 输入不被原地修改。
  const original = [noteSource("a.md")];
  mergeNoteSources(original, [noteSource("a.md", "full")]);
  assert.equal(original[0].readDepth, "summary");

  for (const tempDir of tempDirs) {
    rmSync(tempDir, { recursive: true, force: true });
  }
  console.log("note-source-merge logic ok");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
