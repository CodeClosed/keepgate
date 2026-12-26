import fs from 'node:fs/promises';
import path from 'node:path';

const NOISE_EXACT = new Set([
  'desktop.ini',
  'thumbs.db',
  '.ds_store',
  'ehthumbs.db',
  'iconcache.db'
]);

const NOISE_SUFFIXES = [
  '.tmp',
  '.temp',
  '.part',
  '.crdownload',
  '.partial',
  '.bak~',
  '.swp',
  '.swo'
];

export function normalizeWinPath(rawPath) {
  if (typeof rawPath !== 'string') return '';
  const trimmed = rawPath.trim().replace(/^"(.*)"$/, '$1').trim();
  if (!trimmed) return '';
  const resolved = path.win32.resolve(trimmed);
  const parsed = path.win32.parse(resolved);
  // Preserve drive/UNC root trailing backslash (e.g. Z:\)
  if (resolved.toLowerCase() === parsed.root.toLowerCase()) {
    return parsed.root;
  }
  return resolved.replace(/[\\/]+$/, '');
}

export function compareKey(winPath) {
  const norm = normalizeWinPath(winPath);
  const parsed = path.win32.parse(norm);
  const lower = norm.toLowerCase();
  if (lower === parsed.root.toLowerCase()) {
    return lower;
  }
  return lower.replace(/[\\/]+$/, '');
}

export function isSubPath(childPath, parentPath) {
  const childKey = compareKey(childPath);
  const parentKey = compareKey(parentPath);
  if (!childKey || !parentKey) return false;
  if (childKey === parentKey) return false;
  const parentPrefix = parentKey.endsWith('\\') ? parentKey : `${parentKey}\\`;
  return childKey.startsWith(parentPrefix);
}

export function validatePairPaths(xRaw, yRaw) {
  const x = normalizeWinPath(xRaw);
  const y = normalizeWinPath(yRaw);

  if (!x) {
    return { valid: false, error: 'Choose a Source folder (X).' };
  }
  if (!y) {
    return { valid: false, error: 'Choose a Backup folder (Y).' };
  }

  const xKey = compareKey(x);
  const yKey = compareKey(y);

  if (xKey === yKey) {
    return {
      valid: false,
      error: 'Source (X) and Backup (Y) cannot be the same folder. Choose a separate backup folder.'
    };
  }

  if (isSubPath(y, x) || isSubPath(x, y)) {
    return {
      valid: false,
      error: 'Source (X) and Backup (Y) cannot be nested inside each other. Choose two separate folders.'
    };
  }

  return { valid: true, x, y };
}

export function isNoiseFile(fileName) {
  if (!fileName) return true;
  const lower = path.basename(fileName).toLowerCase();
  if (NOISE_EXACT.has(lower)) return true;
  if (lower.startsWith('~$') || lower.startsWith('.~lock.')) return true;
  if (NOISE_SUFFIXES.some((ext) => lower.endsWith(ext))) return true;
  return false;
}

export function hasNoiseSegment(relPosixPath) {
  if (!relPosixPath) return true;
  const parts = relPosixPath.split('/').filter(Boolean);
  return parts.some((seg) => isNoiseFile(seg));
}

export async function checkFolderAccessible(folderPath) {
  const norm = normalizeWinPath(folderPath);
  const parsed = path.win32.parse(norm);
  const driveRoot = parsed.root || norm;

  if (!norm) {
    return { ok: false, driveRoot: '', reason: 'Path is empty' };
  }

  try {
    await fs.access(driveRoot);
  } catch (err) {
    return {
      ok: false,
      driveRoot,
      reason: `Drive ${driveRoot} is not mounted or accessible`
    };
  }

  try {
    const stat = await fs.stat(norm);
    if (!stat.isDirectory()) {
      return { ok: false, driveRoot, reason: `${norm} is not a folder` };
    }
    await fs.readdir(norm);
    return { ok: true, driveRoot };
  } catch (err) {
    return {
      ok: false,
      driveRoot,
      reason: err && err.code === 'ENOENT'
        ? `Folder ${norm} was not found`
        : `Folder ${norm} is not accessible (${err?.code || 'error'})`
    };
  }
}

export function toRelPosix(rootDir, fullPath) {
  const rel = path.relative(rootDir, fullPath);
  return rel.split(path.sep).join('/');
}

export function fromRelPosix(rootDir, relPosix) {
  const parts = relPosix.split('/').filter(Boolean);
  return path.join(rootDir, ...parts);
}

export function folderBasename(rawPath) {
  const norm = normalizeWinPath(rawPath);
  if (!norm) return 'New Pair';
  const base = path.win32.basename(norm);
  if (base) return base;
  // Drive root like Z:\ -> "Drive Z"
  const m = norm.match(/^([A-Za-z]):/);
  return m ? `Drive ${m[1].toUpperCase()}` : norm;
}

export function isStrictlyInside(targetPath, rootDir) {
  return isSubPath(targetPath, rootDir);
}

export function resolveLoginExecutablePath(env = process.env, execPath = process.execPath) {
  return (env && env.PORTABLE_EXECUTABLE_FILE) ? env.PORTABLE_EXECUTABLE_FILE : execPath;
}

export function buildKeptCopyName(fileName, index = 1) {
  const safeName = String(fileName || '');
  const lastDot = safeName.lastIndexOf('.');
  const hasExt = lastDot > 0;
  const stem = hasExt ? safeName.slice(0, lastDot) : safeName;
  const ext = hasExt ? safeName.slice(lastDot) : '';
  const suffix = index <= 1 ? ' (kept copy)' : ` (kept copy ${index})`;
  return `${stem}${suffix}${ext}`;
}
