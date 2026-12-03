import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  scanRepository,
  workingTreeRevision,
} from "../src/analysis/scanner.js";

test("a repository that grows past the file cap cannot retain a complete snapshot identity", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-inventory-cap-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = { maxFiles: 2 };

  await writeFile(path.join(root, "a.js"), "export const a = 1;\n");
  await writeFile(path.join(root, "b.js"), "export const b = 1;\n");
  const complete = await scanRepository(root, options);
  assert.equal(complete.coverage.inventoryTruncated, false);
  assert.equal(complete.analysisComplete, true);
  assert.equal(await workingTreeRevision(root, options), complete.revision);

  await writeFile(path.join(root, "z.js"), "export const z = 1;\n");
  const truncated = await scanRepository(root, options);
  assert.equal(truncated.coverage.inventoryTruncated, true);
  assert.equal(truncated.analysisComplete, false);
  assert.notEqual(truncated.revision, complete.revision);
  assert.equal(await workingTreeRevision(root, options), truncated.revision);
});

test("a completeness-changing discovery warning changes identity without blocking a pinned update", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "cthru-inventory-warning-"));
  const target = await mkdtemp(path.join(os.tmpdir(), "cthru-link-target-"));
  t.after(() => Promise.all([
    rm(root, { recursive: true, force: true }),
    rm(target, { recursive: true, force: true }),
  ]));

  await writeFile(path.join(root, "main.js"), "export const main = true;\n");
  const complete = await scanRepository(root);
  try {
    await symlink(target, path.join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) {
      t.skip(`Symlinks are unavailable: ${error.code}`);
      return;
    }
    throw error;
  }

  const warned = await scanRepository(root);
  assert.equal(warned.analysisComplete, false);
  assert.ok(warned.warnings.some((warning) => warning.code === "symlink-skipped"));
  assert.notEqual(warned.revision, complete.revision);
  assert.equal(await workingTreeRevision(root), warned.revision);
});
