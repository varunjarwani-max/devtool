import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * Generates a simple, readable unified diff between oldContent and newContent.
 */
export function createUnifiedDiff(
  filePath: string,
  oldContent: string,
  newContent: string
): string {
  const oldLines = oldContent === '' ? [] : oldContent.split('\n');
  const newLines = newContent === '' ? [] : newContent.split('\n');

  const header = [`--- a/${filePath}`, `+++ b/${filePath}`];

  // Find common prefix and suffix for clean minimal hunk
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix += 1;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const contextStart = Math.max(0, prefix - 3);
  const oldEnd = oldLines.length - suffix;
  const newEnd = newLines.length - suffix;
  const contextEndOld = Math.min(oldLines.length, oldEnd + 3);
  const contextEndNew = Math.min(newLines.length, newEnd + 3);

  const oldCount = contextEndOld - contextStart;
  const newCount = contextEndNew - contextStart;

  const hunkHeader = `@@ -${contextStart + 1},${oldCount} +${contextStart + 1},${newCount} @@`;
  const body: string[] = [];

  for (let i = contextStart; i < prefix; i += 1) {
    body.push(` ${oldLines[i]}`);
  }
  for (let i = prefix; i < oldEnd; i += 1) {
    body.push(`-${oldLines[i]}`);
  }
  for (let i = prefix; i < newEnd; i += 1) {
    body.push(`+${newLines[i]}`);
  }
  for (let i = oldEnd; i < contextEndOld; i += 1) {
    body.push(` ${oldLines[i]}`);
  }

  return [...header, hunkHeader, ...body].join('\n');
}

export interface ApplyResult {
  applied: boolean;
  targetFile: string;
  backupFile?: string;
}

/**
 * Safely writes newContent to targetFile ONLY after creating a backup
 * of the original file if it exists.
 */
export function writeWithBackup(targetFile: string, newContent: string): ApplyResult {
  const dir = path.dirname(targetFile);
  fs.mkdirSync(dir, { recursive: true });

  let backupFile: string | undefined;
  if (fs.existsSync(targetFile)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    backupFile = `${targetFile}.unstick.bak.${stamp}`;
    fs.copyFileSync(targetFile, backupFile);
  }

  fs.writeFileSync(targetFile, newContent, 'utf8');
  return {
    applied: true,
    targetFile,
    backupFile,
  };
}
