import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Create one automatically cleaned directory for a Node test. */
export async function temporaryDirectory(testContext, prefix = 'cthru-test-') {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  testContext.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** Create the common isolated subject/workspace pair used by service tests. */
export async function temporarySubject(testContext, prefix = 'cthru-subject-') {
  const root = await temporaryDirectory(testContext, prefix);
  const repository = path.join(root, 'subject');
  const workspace = path.join(root, 'workspace');
  await mkdir(repository, { recursive: true });
  return {
    root,
    repository,
    workspace,
    write: async (relative, text) => {
      const filename = path.join(repository, relative);
      await mkdir(path.dirname(filename), { recursive: true });
      await writeFile(filename, text);
      return filename;
    },
  };
}
