import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { StateStore } from '../src/main/store.js';
import { SyncEngine } from '../src/main/sync-engine.js';
import { createSafeTrashFn } from '../src/main/recycle.js';
import { validatePairPaths, resolveLoginExecutablePath, buildKeptCopyName } from '../src/main/path-utils.js';

async function createSandbox() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'keepgate-test-'));
  const userData = path.join(base, 'userdata');
  const srcA = path.join(base, 'sourceA');
  const dstA = path.join(base, 'backupA');
  const srcB = path.join(base, 'sourceB');
  const dstB = path.join(base, 'backupB');
  await Promise.all([
    fs.mkdir(userData, { recursive: true }),
    fs.mkdir(srcA, { recursive: true }),
    fs.mkdir(dstA, { recursive: true }),
    fs.mkdir(srcB, { recursive: true }),
    fs.mkdir(dstB, { recursive: true })
  ]);

  const trashed = [];
  const notifications = [];
  const store = new StateStore(userData);
  await store.load();
  const engine = new SyncEngine(store, {
    trashFn: async (targetPath) => {
      trashed.push(path.resolve(targetPath));
      // Emulate Recycle Bin removal on the filesystem
      await fs.rm(targetPath, { recursive: true, force: true });
    },
    notifyFn: (note) => notifications.push(note),
    emptyRootConfirmMs: 50
  });

  const cleanup = async () => {
    engine.stop();
    await store.flush().catch(() => {});
    await fs.rm(base, { recursive: true, force: true });
  };

  return { base, srcA, dstA, srcB, dstB, store, engine, trashed, notifications, cleanup };
}

test('path validation rejects identical and nested X/Y folders', () => {
  assert.equal(validatePairPaths('D:\\Work', 'D:\\Work').valid, false);
  assert.equal(validatePairPaths('d:\\work\\', 'D:\\WORK').valid, false);
  assert.equal(validatePairPaths('D:\\Work', 'D:\\Work\\Backup').valid, false);
  assert.equal(validatePairPaths('D:\\Work\\Sub', 'D:\\Work').valid, false);
  assert.equal(validatePairPaths('Z:\\My Folders', 'D:\\Backups\\WorkDrive').valid, true);
  assert.equal(validatePairPaths('', 'D:\\Backups').valid, false);
});

test('initial sync copies files X -> Y and skips temp/lock noise files', async () => {
  const sb = await createSandbox();
  try {
    await fs.writeFile(path.join(sb.srcA, 'report.txt'), 'hello keepgate');
    await fs.mkdir(path.join(sb.srcA, 'sub'), { recursive: true });
    await fs.writeFile(path.join(sb.srcA, 'sub', 'notes.md'), '# notes');
    await fs.writeFile(path.join(sb.srcA, 'desktop.ini'), 'noise');
    await fs.writeFile(path.join(sb.srcA, '~$report.docx'), 'lock');
    await fs.writeFile(path.join(sb.srcA, 'draft.tmp'), 'tmp');

    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });
    assert.equal(pair.status, 'active');

    assert.equal(await fs.readFile(path.join(sb.dstA, 'report.txt'), 'utf8'), 'hello keepgate');
    assert.equal(await fs.readFile(path.join(sb.dstA, 'sub', 'notes.md'), 'utf8'), '# notes');

    await assert.rejects(() => fs.access(path.join(sb.dstA, 'desktop.ini')));
    await assert.rejects(() => fs.access(path.join(sb.dstA, '~$report.docx')));
    await assert.rejects(() => fs.access(path.join(sb.dstA, 'draft.tmp')));
    assert.equal(sb.store.getPendingDeletions().length, 0);
  } finally {
    await sb.cleanup();
  }
});

test('adding and modifying files in X mirrors automatically to Y', async () => {
  const sb = await createSandbox();
  try {
    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });
    const fileX = path.join(sb.srcA, 'doc.txt');
    const fileY = path.join(sb.dstA, 'doc.txt');

    await fs.writeFile(fileX, 'version 1');
    await sb.engine.scanPair(pair.id);
    assert.equal(await fs.readFile(fileY, 'utf8'), 'version 1');

    await fs.writeFile(fileX, 'version 2 updated content');
    await sb.engine.scanPair(pair.id);
    assert.equal(await fs.readFile(fileY, 'utf8'), 'version 2 updated content');
    assert.equal(sb.store.getPendingDeletions().length, 0);
  } finally {
    await sb.cleanup();
  }
});

test('deleting in X leaves Y intact and queues a pending deletion', async () => {
  const sb = await createSandbox();
  try {
    const fileX = path.join(sb.srcA, 'important.txt');
    const fileY = path.join(sb.dstA, 'important.txt');
    await fs.writeFile(fileX, 'precious data');

    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });
    assert.equal(await fs.readFile(fileY, 'utf8'), 'precious data');

    await fs.unlink(fileX);
    await sb.engine.scanPair(pair.id);

    // Must remain untouched in Y!
    assert.equal(await fs.readFile(fileY, 'utf8'), 'precious data');
    assert.equal(sb.trashed.length, 0);

    const pending = sb.store.getPendingDeletions();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].fileName, 'important.txt');
    assert.equal(path.resolve(pending[0].pathY), path.resolve(fileY));
  } finally {
    await sb.cleanup();
  }
});

test('approveDeletion calls trashFn on exact Y path and logs Recycled', async () => {
  const sb = await createSandbox();
  try {
    const fileX = path.join(sb.srcA, 'old.txt');
    const fileY = path.join(sb.dstA, 'old.txt');
    await fs.writeFile(fileX, 'bye');

    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });
    await fs.unlink(fileX);
    await sb.engine.scanPair(pair.id);

    const pending = sb.store.getPendingDeletions();
    assert.equal(pending.length, 1);

    const res = await sb.engine.approveDeletion(pending[0].id);
    assert.equal(res.recycled, 1);
    assert.equal(res.errors.length, 0);
    assert.deepEqual(sb.trashed, [path.resolve(fileY)]);
    assert.equal(sb.store.getPendingDeletions().length, 0);

    const latestLog = sb.store.getPublicState().activityLog[0];
    assert.equal(latestLog.type, 'Recycled');
  } finally {
    await sb.cleanup();
  }
});

test('keepDeletion retains file in Y and does not re-queue on future scans', async () => {
  const sb = await createSandbox();
  try {
    const fileX = path.join(sb.srcA, 'keepme.txt');
    const fileY = path.join(sb.dstA, 'keepme.txt');
    await fs.writeFile(fileX, 'stay safe');

    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });
    await fs.unlink(fileX);
    await sb.engine.scanPair(pair.id);

    const [item] = sb.store.getPendingDeletions();
    const res = await sb.engine.keepDeletion(item.id);
    assert.equal(res.kept, 1);
    assert.equal(sb.trashed.length, 0);
    assert.equal(await fs.readFile(fileY, 'utf8'), 'stay safe');

    // Scan again — must stay retained without nagging
    await sb.engine.scanPair(pair.id);
    assert.equal(sb.store.getPendingDeletions().length, 0);
    assert.equal(await fs.readFile(fileY, 'utf8'), 'stay safe');

    const keptLog = sb.store.getPublicState().activityLog.find((l) => l.type === 'Kept');
    assert.ok(keptLog);
  } finally {
    await sb.cleanup();
  }
});

test('renaming a file in X moves it in Y with zero pending deletions', async () => {
  const sb = await createSandbox();
  try {
    const oldX = path.join(sb.srcA, 'Notes.md');
    const newX = path.join(sb.srcA, 'Project-Plan.md');
    const oldY = path.join(sb.dstA, 'Notes.md');
    const newY = path.join(sb.dstA, 'Project-Plan.md');

    await fs.writeFile(oldX, 'exact content to match rename fingerprint 1234567890');
    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });

    await fs.rename(oldX, newX);
    await sb.engine.scanPair(pair.id);

    assert.equal(sb.store.getPendingDeletions().length, 0);
    assert.equal(sb.trashed.length, 0);
    assert.equal(await fs.readFile(newY, 'utf8'), 'exact content to match rename fingerprint 1234567890');
    await assert.rejects(() => fs.access(oldY));

    const renameLog = sb.store.getPublicState().activityLog.find((l) => l.type === 'Renamed');
    assert.ok(renameLog);
  } finally {
    await sb.cleanup();
  }
});

test('unmounted/missing source X pauses offline with zero false deletions and recovers', async () => {
  const sb = await createSandbox();
  try {
    const fileX = path.join(sb.srcA, 'keep.txt');
    const fileY = path.join(sb.dstA, 'keep.txt');
    await fs.writeFile(fileX, 'still here');

    const pair = await sb.engine.addPair({ name: 'DriveZ', x: sb.srcA, y: sb.dstA });
    const movedAway = path.join(sb.base, 'sourceA_unmounted');
    await sb.engine._closeWatcher(pair.id);
    await fs.rename(sb.srcA, movedAway);

    await sb.engine.scanPair(pair.id);
    assert.equal(sb.store.getPair(pair.id).status, 'offline');
    assert.equal(sb.store.getPendingDeletions().length, 0);
    assert.equal(await fs.readFile(fileY, 'utf8'), 'still here');

    // Reconnect drive
    await fs.rename(movedAway, sb.srcA);
    await sb.engine.scanPair(pair.id);
    assert.equal(sb.store.getPair(pair.id).status, 'active');
    assert.equal(sb.store.getPendingDeletions().length, 0);
  } finally {
    await sb.cleanup();
  }
});

test('pair-filtered bulk Keep and bulk Recycle Bin affect only the targeted pair', async () => {
  const sb = await createSandbox();
  try {
    await fs.writeFile(path.join(sb.srcA, 'a1.txt'), 'a1');
    await fs.writeFile(path.join(sb.srcA, 'a2.txt'), 'a2');
    await fs.writeFile(path.join(sb.srcB, 'b1.txt'), 'b1');

    const pairA = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });
    const pairB = await sb.engine.addPair({ name: 'Beta', x: sb.srcB, y: sb.dstB });

    await fs.unlink(path.join(sb.srcA, 'a1.txt'));
    await fs.unlink(path.join(sb.srcA, 'a2.txt'));
    await fs.unlink(path.join(sb.srcB, 'b1.txt'));
    await sb.engine.scanPair(pairA.id);
    await sb.engine.scanPair(pairB.id);

    assert.equal(sb.store.getPendingDeletions().length, 3);

    // Bulk keep ONLY pairA
    const keepRes = await sb.engine.keepAll(pairA.id);
    assert.equal(keepRes.kept, 2);
    assert.equal(sb.store.getPendingDeletions().length, 1);
    assert.equal(sb.store.getPendingDeletions()[0].pairId, pairB.id);

    // Bulk recycle ONLY pairB
    const binRes = await sb.engine.approveAll(pairB.id);
    assert.equal(binRes.recycled, 1);
    assert.equal(sb.store.getPendingDeletions().length, 0);
    assert.equal(await fs.readFile(path.join(sb.dstA, 'a1.txt'), 'utf8'), 'a1');
    assert.equal(await fs.readFile(path.join(sb.dstA, 'a2.txt'), 'utf8'), 'a2');
    assert.deepEqual(sb.trashed, [path.resolve(path.join(sb.dstB, 'b1.txt'))]);
  } finally {
    await sb.cleanup();
  }
});

test('createSafeTrashFn uses native Recycle Bin directly when supported', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'keepgate-recycle-native-'));
  const tmpStage = path.join(base, 'stage');
  await fs.mkdir(tmpStage, { recursive: true });
  try {
    const file = path.join(base, 'doc.pdf');
    await fs.writeFile(file, 'native recycle');
    const calls = [];
    const safeTrash = createSafeTrashFn({
      tmpBaseDir: tmpStage,
      nativeTrashFn: async (p) => {
        calls.push(p);
        await fs.unlink(p);
      }
    });

    const res = await safeTrash(file);
    assert.equal(res.method, 'native');
    assert.deepEqual(calls, [path.resolve(file)]);
    assert.deepEqual(await fs.readdir(tmpStage), []);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('createSafeTrashFn stages virtual-drive files to Recycle Bin before removing original', async () => {
  const sb = await createSandbox();
  const stageRoot = path.join(sb.base, 'local-tmp');
  await fs.mkdir(stageRoot, { recursive: true });

  const recycledSnapshots = [];
  const safeTrash = createSafeTrashFn({
    tmpBaseDir: stageRoot,
    nativeTrashFn: async (targetPath) => {
      // Simulate virtual drive (e.g. Z:\ WorkDrive TrueSync) rejecting shell.trashItem
      if (path.resolve(targetPath).startsWith(path.resolve(sb.dstA))) {
        throw new Error('Failed to perform delete operation');
      }
      const bytes = await fs.readFile(targetPath);
      recycledSnapshots.push({
        fileName: path.basename(targetPath),
        bytes: bytes.toString('utf8')
      });
      await fs.unlink(targetPath);
    }
  });

  const engine2 = new SyncEngine(sb.store, {
    trashFn: safeTrash,
    emptyRootConfirmMs: 50
  });

  try {
    const fileX = path.join(sb.srcA, 'QuarterlyReport.pdf');
    const fileY = path.join(sb.dstA, 'QuarterlyReport.pdf');
    await fs.writeFile(fileX, 'quarterly report bytes');

    const pair = await engine2.addPair({ name: 'test', x: sb.srcA, y: sb.dstA });
    await fs.unlink(fileX);
    await engine2.scanPair(pair.id);

    const [item] = sb.store.getPendingDeletions();
    assert.ok(item);

    const res = await engine2.approveDeletion(item.id);
    assert.equal(res.recycled, 1);
    assert.equal(res.errors.length, 0);

    // Staged copy was sent to Recycle Bin with exact filename and content
    assert.deepEqual(recycledSnapshots, [
      { fileName: 'QuarterlyReport.pdf', bytes: 'quarterly report bytes' }
    ]);
    // Original removed from Y
    await assert.rejects(() => fs.access(fileY));
    // Staging directory cleaned up
    assert.deepEqual(await fs.readdir(stageRoot), []);
    // Queue cleared and Recycled logged
    assert.equal(sb.store.getPendingDeletions().length, 0);
    assert.equal(sb.store.getPublicState().activityLog[0].type, 'Recycled');
  } finally {
    engine2.stop();
    await sb.cleanup();
  }
});

test('createSafeTrashFn leaves original intact when staging Recycle Bin fails', async () => {
  const sb = await createSandbox();
  const stageRoot = path.join(sb.base, 'local-tmp');
  await fs.mkdir(stageRoot, { recursive: true });

  const safeTrash = createSafeTrashFn({
    tmpBaseDir: stageRoot,
    nativeTrashFn: async () => {
      throw new Error('Recycle Bin unavailable');
    }
  });

  const engine2 = new SyncEngine(sb.store, {
    trashFn: safeTrash,
    emptyRootConfirmMs: 50
  });

  try {
    const fileX = path.join(sb.srcA, 'keep-safe.pdf');
    const fileY = path.join(sb.dstA, 'keep-safe.pdf');
    await fs.writeFile(fileX, 'must not disappear');

    const pair = await engine2.addPair({ name: 'test', x: sb.srcA, y: sb.dstA });
    await fs.unlink(fileX);
    await engine2.scanPair(pair.id);

    const [item] = sb.store.getPendingDeletions();
    const res = await engine2.approveDeletion(item.id);
    assert.equal(res.recycled, 0);
    assert.equal(res.errors.length, 1);

    // Original must remain untouched in Y and still queued
    assert.equal(await fs.readFile(fileY, 'utf8'), 'must not disappear');
    assert.equal(sb.store.getPendingDeletions().length, 1);
    assert.deepEqual(await fs.readdir(stageRoot), []);
  } finally {
    engine2.stop();
    await sb.cleanup();
  }
});

test('empty-root guard does not re-trigger after all files are already queued', async () => {
  const sb = await createSandbox();
  try {
    for (let i = 1; i <= 6; i++) {
      await fs.writeFile(path.join(sb.srcA, `file${i}.txt`), `data-${i}`);
    }
    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });

    for (let i = 1; i <= 6; i++) {
      await fs.unlink(path.join(sb.srcA, `file${i}.txt`));
    }

    // First scan triggers the empty-root verification guard
    await sb.engine.scanPair(pair.id);
    assert.equal(sb.store.getPair(pair.id).status, 'offline');
    assert.equal(sb.store.getPendingDeletions().length, 0);

    // Wait past confirmation window and scan again — all 6 queue cleanly
    await new Promise((r) => setTimeout(r, 90));
    await sb.engine.scanPair(pair.id);
    assert.equal(sb.store.getPair(pair.id).status, 'active');
    assert.equal(sb.store.getPendingDeletions().length, 6);

    const guardCountAfterQueue = sb.store.getPublicState().activityLog.filter(
      (l) => l.type === 'Guard'
    ).length;

    // Third scan must stay active and must NOT emit another Guard warning
    await sb.engine.scanPair(pair.id);
    assert.equal(sb.store.getPair(pair.id).status, 'active');
    assert.equal(sb.store.getPendingDeletions().length, 6);
    const guardCountAfterThird = sb.store.getPublicState().activityLog.filter(
      (l) => l.type === 'Guard'
    ).length;
    assert.equal(guardCountAfterThird, guardCountAfterQueue);
  } finally {
    await sb.cleanup();
  }
});

test('resolveLoginExecutablePath prefers PORTABLE_EXECUTABLE_FILE over execPath', () => {
  assert.equal(
    resolveLoginExecutablePath(
      { PORTABLE_EXECUTABLE_FILE: 'D:\\projects\\KeepGate\\dist\\KeepGate.exe' },
      'C:\\Temp\\abc\\KeepGate.exe'
    ),
    'D:\\projects\\KeepGate\\dist\\KeepGate.exe'
  );
  assert.equal(
    resolveLoginExecutablePath({}, 'C:\\Apps\\KeepGate.exe'),
    'C:\\Apps\\KeepGate.exe'
  );
  assert.equal(buildKeptCopyName('report.pdf', 1), 'report (kept copy).pdf');
  assert.equal(buildKeptCopyName('report.pdf', 2), 'report (kept copy 2).pdf');
  assert.equal(buildKeptCopyName('README', 1), 'README (kept copy)');
  assert.equal(buildKeptCopyName('.gitignore', 1), '.gitignore (kept copy)');
});

test('new file in X colliding with Keep in Y triggers conflict without overwriting Y', async () => {
  const sb = await createSandbox();
  try {
    const fileX = path.join(sb.srcA, 'report.txt');
    const fileY = path.join(sb.dstA, 'report.txt');
    const otherX = path.join(sb.srcA, 'other.txt');
    const otherY = path.join(sb.dstA, 'other.txt');

    await fs.writeFile(fileX, 'old kept content');
    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });

    await fs.unlink(fileX);
    await sb.engine.scanPair(pair.id);
    const [del] = sb.store.getPendingDeletions();
    await sb.engine.keepDeletion(del.id);

    // Put a DIFFERENT file with the same name in X, plus an unrelated new file
    await fs.writeFile(fileX, 'brand new content from X');
    await fs.writeFile(otherX, 'normal sync file');
    await sb.engine.scanPair(pair.id);

    // Old Y must be untouched, conflict queued, other file still copied normally
    assert.equal(await fs.readFile(fileY, 'utf8'), 'old kept content');
    assert.equal(await fs.readFile(otherY, 'utf8'), 'normal sync file');

    const conflicts = sb.store.getPublicState().pendingConflicts;
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].origin, 'retained');
    assert.equal(conflicts[0].fileName, 'report.txt');
    assert.equal(sb.trashed.length, 0);

    // Wait for debounced conflict notification
    await new Promise((r) => setTimeout(r, 2200));
    const conflictNote = sb.notifications.find((n) => n.kind === 'conflict');
    assert.ok(conflictNote);
    assert.match(conflictNote.title, /File conflict/);
  } finally {
    await sb.cleanup();
  }
});

test('new file in X colliding with pending deletion upgrades to conflict without duplicate prompts', async () => {
  const sb = await createSandbox();
  try {
    const fileX = path.join(sb.srcA, 'doc.txt');
    const fileY = path.join(sb.dstA, 'doc.txt');
    await fs.writeFile(fileX, 'original y data');
    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });

    await fs.unlink(fileX);
    await sb.engine.scanPair(pair.id);
    assert.equal(sb.store.getPendingDeletions().length, 1);

    await fs.writeFile(fileX, 'completely different new x data');
    await sb.engine.scanPair(pair.id);

    assert.equal(await fs.readFile(fileY, 'utf8'), 'original y data');
    assert.equal(sb.store.getPendingDeletions().length, 0);
    const conflicts = sb.store.getPendingConflicts();
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].origin, 'pending-deletion');
  } finally {
    await sb.cleanup();
  }
});

test('resolveConflict keep-both renames old Y copy with incrementing suffix and copies new X', async () => {
  const sb = await createSandbox();
  try {
    const fileX = path.join(sb.srcA, 'notes.txt');
    const fileY = path.join(sb.dstA, 'notes.txt');
    await fs.writeFile(fileX, 'v1');
    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });

    // First conflict
    await fs.unlink(fileX);
    await sb.engine.scanPair(pair.id);
    await sb.engine.keepDeletion(sb.store.getPendingDeletions()[0].id);
    await fs.writeFile(fileX, 'v2');
    await sb.engine.scanPair(pair.id);

    const r1 = await sb.engine.resolveConflict(sb.store.getPendingConflicts()[0].id, 'keep-both');
    assert.equal(r1.ok, true);
    assert.equal(r1.keptFileName, 'notes (kept copy).txt');
    assert.equal(await fs.readFile(path.join(sb.dstA, 'notes (kept copy).txt'), 'utf8'), 'v1');
    assert.equal(await fs.readFile(fileY, 'utf8'), 'v2');
    assert.equal(sb.store.getPendingConflicts().length, 0);

    // Second conflict for the same file name
    await fs.unlink(fileX);
    await sb.engine.scanPair(pair.id);
    await sb.engine.keepDeletion(sb.store.getPendingDeletions()[0].id);
    await fs.writeFile(fileX, 'v3');
    await sb.engine.scanPair(pair.id);

    const r2 = await sb.engine.resolveConflict(sb.store.getPendingConflicts()[0].id, 'keep-both');
    assert.equal(r2.ok, true);
    assert.equal(r2.keptFileName, 'notes (kept copy 2).txt');
    assert.equal(await fs.readFile(path.join(sb.dstA, 'notes (kept copy 2).txt'), 'utf8'), 'v2');
    assert.equal(await fs.readFile(fileY, 'utf8'), 'v3');
  } finally {
    await sb.cleanup();
  }
});

test('resolveConflict replace recycles old Y first and aborts safely if trashFn fails', async () => {
  const sb = await createSandbox();
  try {
    const fileX = path.join(sb.srcA, 'deck.txt');
    const fileY = path.join(sb.dstA, 'deck.txt');
    await fs.writeFile(fileX, 'old deck');
    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });

    await fs.unlink(fileX);
    await sb.engine.scanPair(pair.id);
    await sb.engine.keepDeletion(sb.store.getPendingDeletions()[0].id);

    await fs.writeFile(fileX, 'new deck');
    await sb.engine.scanPair(pair.id);
    const conflictId = sb.store.getPendingConflicts()[0].id;

    // Simulate Recycle Bin failure first — old Y MUST stay intact and conflict MUST remain pending
    const origTrash = sb.engine.trashFn;
    sb.engine.trashFn = async () => { throw new Error('Bin locked'); };
    const failed = await sb.engine.resolveConflict(conflictId, 'replace');
    assert.equal(failed.ok, false);
    assert.match(failed.error, /Bin locked/);
    assert.equal(await fs.readFile(fileY, 'utf8'), 'old deck');
    assert.equal(sb.store.getPendingConflicts().length, 1);

    // Restore working trashFn — old Y gets recycled BEFORE new X is copied
    sb.engine.trashFn = origTrash;
    const ok = await sb.engine.resolveConflict(conflictId, 'replace');
    assert.equal(ok.ok, true);
    assert.deepEqual(sb.trashed, [path.resolve(fileY)]);
    assert.equal(await fs.readFile(fileY, 'utf8'), 'new deck');
    assert.equal(sb.store.getPendingConflicts().length, 0);
  } finally {
    await sb.cleanup();
  }
});

test('resolveConflict keep-old ignores same X fingerprint and re-prompts if X changes', async () => {
  const sb = await createSandbox();
  try {
    const fileX = path.join(sb.srcA, 'photo.txt');
    const fileY = path.join(sb.dstA, 'photo.txt');
    await fs.writeFile(fileX, 'kept old photo');
    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });

    await fs.unlink(fileX);
    await sb.engine.scanPair(pair.id);
    await sb.engine.keepDeletion(sb.store.getPendingDeletions()[0].id);

    await fs.writeFile(fileX, 'new photo v2');
    await sb.engine.scanPair(pair.id);
    const [c1] = sb.store.getPendingConflicts();
    const res = await sb.engine.resolveConflict(c1.id, 'keep-old');
    assert.equal(res.ok, true);
    assert.equal(await fs.readFile(fileY, 'utf8'), 'kept old photo');
    assert.equal(sb.store.getPendingConflicts().length, 0);

    // Subsequent scan with SAME v2 file must NOT overwrite Y or re-prompt
    await sb.engine.scanPair(pair.id);
    assert.equal(await fs.readFile(fileY, 'utf8'), 'kept old photo');
    assert.equal(sb.store.getPendingConflicts().length, 0);

    // Changing X to v3 MUST trigger a new conflict
    await fs.writeFile(fileX, 'new photo v3');
    await sb.engine.scanPair(pair.id);
    assert.equal(await fs.readFile(fileY, 'utf8'), 'kept old photo');
    assert.equal(sb.store.getPendingConflicts().length, 1);
  } finally {
    await sb.cleanup();
  }
});

test('restoring identical file in X resolves pending deletion as Restored with 0 conflicts', async () => {
  const sb = await createSandbox();
  try {
    const fileX = path.join(sb.srcA, 'exact.txt');
    const fileY = path.join(sb.dstA, 'exact.txt');
    await fs.writeFile(fileX, 'exact identical bytes');
    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });

    await fs.unlink(fileX);
    await sb.engine.scanPair(pair.id);
    assert.equal(sb.store.getPendingDeletions().length, 1);

    await fs.writeFile(fileX, 'exact identical bytes');
    await sb.engine.scanPair(pair.id);

    assert.equal(sb.store.getPendingDeletions().length, 0);
    assert.equal(sb.store.getPendingConflicts().length, 0);
    assert.equal(await fs.readFile(fileY, 'utf8'), 'exact identical bytes');
    assert.ok(sb.store.getPublicState().activityLog.some((l) => l.type === 'Restored'));
  } finally {
    await sb.cleanup();
  }
});

test('renaming another file in X onto a protected Keep in Y name triggers conflict instead of overwriting', async () => {
  const sb = await createSandbox();
  try {
    const keptX = path.join(sb.srcA, 'target.txt');
    const keptY = path.join(sb.dstA, 'target.txt');
    const otherX = path.join(sb.srcA, 'source-other.txt');

    await fs.writeFile(keptX, 'protected kept target content');
    await fs.writeFile(otherX, 'different bytes from renamed file');
    const pair = await sb.engine.addPair({ name: 'Alpha', x: sb.srcA, y: sb.dstA });

    // Delete target.txt and Keep in Y
    await fs.unlink(keptX);
    await sb.engine.scanPair(pair.id);
    await sb.engine.keepDeletion(sb.store.getPendingDeletions()[0].id);

    // Rename source-other.txt -> target.txt in X
    await fs.rename(otherX, keptX);
    await sb.engine.scanPair(pair.id);

    assert.equal(await fs.readFile(keptY, 'utf8'), 'protected kept target content');
    const conflicts = sb.store.getPendingConflicts();
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].fileName, 'target.txt');
    assert.equal(conflicts[0].origin, 'retained');
  } finally {
    await sb.cleanup();
  }
});

test('Word New -> Rename workflow over kept hello.docx triggers conflict instead of overwriting Y', async () => {
  const sb = await createSandbox();
  try {
    const newWordX = path.join(sb.srcA, 'New Microsoft Word Document.docx');
    const helloX = path.join(sb.srcA, 'hello.docx');
    const helloY = path.join(sb.dstA, 'hello.docx');

    // Create New Microsoft Word Document.docx (0 bytes) -> rename -> edit -> sync
    await fs.writeFile(newWordX, '');
    const pair = await sb.engine.addPair({ name: 'test', x: sb.srcA, y: sb.dstA });
    await fs.rename(newWordX, helloX);
    await sb.engine.scanPair(pair.id);
    await fs.writeFile(helloX, 'important word doc');
    await sb.engine.scanPair(pair.id);
    assert.equal(await fs.readFile(helloY, 'utf8'), 'important word doc');

    // Delete hello.docx in X and choose Keep in Y
    await fs.unlink(helloX);
    await sb.engine.scanPair(pair.id);
    await sb.engine.keepDeletion(sb.store.getPendingDeletions()[0].id);

    // Create a second New Microsoft Word Document.docx (0 bytes) -> sync -> rename to hello.docx -> sync
    await fs.writeFile(newWordX, '');
    await sb.engine.scanPair(pair.id);
    await fs.rename(newWordX, helloX);
    await sb.engine.scanPair(pair.id);

    assert.equal(await fs.readFile(helloY, 'utf8'), 'important word doc');
    const conflicts = sb.store.getPendingConflicts();
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].fileName, 'hello.docx');
    assert.equal(conflicts[0].origin, 'retained');

    await new Promise((r) => setTimeout(r, 700));
    const conflictNote = sb.notifications.find((n) => n.kind === 'conflict');
    assert.ok(conflictNote);
  } finally {
    await sb.cleanup();
  }
});

test('case-insensitive Windows collision (Hello.docx kept vs hello.docx in X) triggers conflict', async () => {
  const sb = await createSandbox();
  try {
    const upperX = path.join(sb.srcA, 'Hello.docx');
    const lowerX = path.join(sb.srcA, 'hello.docx');
    const yFile = path.join(sb.dstA, 'Hello.docx');

    await fs.writeFile(upperX, 'old v1');
    const pair = await sb.engine.addPair({ name: 'test', x: sb.srcA, y: sb.dstA });

    await fs.unlink(upperX);
    await sb.engine.scanPair(pair.id);
    await sb.engine.keepDeletion(sb.store.getPendingDeletions()[0].id);

    // Write lowercase hello.docx in X — must collide with retained Hello.docx
    await fs.writeFile(lowerX, 'new v2');
    await sb.engine.scanPair(pair.id);

    assert.equal(await fs.readFile(yFile, 'utf8'), 'old v1');
    const conflicts = sb.store.getPendingConflicts();
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].origin, 'retained');
  } finally {
    await sb.cleanup();
  }
});
