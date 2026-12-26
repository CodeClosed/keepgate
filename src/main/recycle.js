import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function removeWithRetry(targetPath, isDirectory, retries = 4) {
  let lastErr = null;
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      if (isDirectory) {
        await fs.rm(targetPath, { recursive: true, force: false });
      } else {
        await fs.unlink(targetPath);
      }
      return;
    } catch (err) {
      if (err && err.code === 'ENOENT') return;
      lastErr = err;
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        await fs.chmod(targetPath, 0o666).catch(() => {});
        await sleep(300 * (attempt + 1));
        continue;
      }
      if (err && err.code === 'EBUSY') {
        await sleep(300 * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

/**
 * Wraps a native OS Recycle Bin function (e.g. Electron's `shell.trashItem`) with a
 * safe staging fallback for mounted virtual/cloud drives (like Z:\ WorkDrive TrueSync)
 * that lack a local `$Recycle.Bin` volume.
 */
export function createSafeTrashFn({ nativeTrashFn, tmpBaseDir = os.tmpdir() }) {
  if (typeof nativeTrashFn !== 'function') {
    throw new Error('nativeTrashFn must be a function');
  }

  return async function safeTrash(targetPath) {
    const resolved = path.resolve(targetPath);

    // 1. Try native Recycle Bin directly first.
    try {
      await nativeTrashFn(resolved);
      return { method: 'native' };
    } catch (nativeErr) {
      // 2. Verify whether the original even exists.
      let stat;
      try {
        stat = await fs.stat(resolved);
      } catch (statErr) {
        if (statErr && statErr.code === 'ENOENT') {
          return { method: 'already-gone' };
        }
        throw nativeErr;
      }

      // 3. Stage a local copy in tmpBaseDir so Windows can send it to the real Recycle Bin.
      const isDir = stat.isDirectory();
      let stageDir = null;
      try {
        stageDir = await fs.mkdtemp(path.join(tmpBaseDir, 'keepgate-bin-'));
        const stagedTarget = path.join(stageDir, path.basename(resolved));

        if (isDir) {
          await fs.cp(resolved, stagedTarget, { recursive: true, preserveTimestamps: true });
        } else {
          await fs.copyFile(resolved, stagedTarget);
          await fs.utimes(stagedTarget, stat.atime, stat.mtime).catch(() => {});
        }

        // Only remove original AFTER the staged copy is safely in the Windows Recycle Bin.
        await nativeTrashFn(path.resolve(stagedTarget));
      } finally {
        if (stageDir) {
          await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
        }
      }

      // 4. Now remove original from the virtual/cloud drive.
      await removeWithRetry(resolved, isDir);
      return { method: 'staged-recycle' };
    }
  };
}
