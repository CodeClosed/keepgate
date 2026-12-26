export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function breakablePath(p) {
  return escapeHtml(p).replace(/\\/g, '\\<wbr>');
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatRelativeTime(iso) {
  if (!iso) return 'Never';
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 5) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  return `${diffDays}d ago`;
}

export function validatePathsClient(xRaw, yRaw) {
  const norm = (s) => (s || '').trim().replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  const x = norm(xRaw);
  const y = norm(yRaw);
  if (!x || !y) return '';
  if (x === y) {
    return 'Source (X) and Backup (Y) cannot be the same folder. Choose a separate backup folder.';
  }
  const xPrefix = x.endsWith('\\') ? x : `${x}\\`;
  const yPrefix = y.endsWith('\\') ? y : `${y}\\`;
  if (y.startsWith(xPrefix) || x.startsWith(yPrefix)) {
    return 'Source (X) and Backup (Y) cannot be nested inside each other. Choose two separate folders.';
  }
  return '';
}

export function folderBasename(rawPath) {
  const cleaned = (rawPath || '').trim().replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || 'New Pair';
}

/**
 * Groups pending deletion entries sharing the same parent folder inside a pair
 * when there are 2+ files removed from that folder.
 */
export function groupDeletions(items) {
  const byPairAndDir = new Map();
  for (const item of items) {
    const slashIdx = item.relPath.lastIndexOf('/');
    const parentDir = slashIdx > 0 ? item.relPath.slice(0, slashIdx) : '';
    const key = `${item.pairId}::${parentDir}`;
    if (!byPairAndDir.has(key)) {
      byPairAndDir.set(key, { parentDir, pairId: item.pairId, pairName: item.pairName, items: [] });
    }
    byPairAndDir.get(key).items.push(item);
  }

  const groups = [];
  for (const [key, group] of byPairAndDir.entries()) {
    if (group.parentDir && group.items.length >= 2) {
      const totalSize = group.items.reduce((sum, it) => sum + (it.size || 0), 0);
      const latest = group.items
        .map((it) => it.deletedAt)
        .sort()
        .pop();
      const firstPathY = group.items[0].pathY;
      const folderPathY = firstPathY.slice(0, Math.max(0, firstPathY.length - group.items[0].fileName.length - 1));
      groups.push({
        key,
        isGroup: true,
        ids: group.items.map((it) => it.id),
        pairId: group.pairId,
        pairName: group.pairName,
        title: `${group.parentDir.split('/').pop()}/ (${group.items.length} files)`,
        pathY: folderPathY || group.parentDir,
        size: totalSize,
        deletedAt: latest,
        children: group.items
      });
    } else {
      for (const item of group.items) {
        groups.push({
          key: item.id,
          isGroup: false,
          ids: [item.id],
          pairId: item.pairId,
          pairName: item.pairName,
          title: item.fileName,
          pathY: item.pathY,
          size: item.size || 0,
          deletedAt: item.deletedAt,
          children: null
        });
      }
    }
  }
  return groups;
}
