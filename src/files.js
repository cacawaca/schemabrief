import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', 'vendor']);

/** SQL text of a file, or of all .sql files below a folder in natural order (2_x.sql before 10_x.sql). */
export function readSources(path) {
  if (!statSync(path).isDirectory()) return [{ name: path, text: decode(readFileSync(path)) }];
  const found = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }))) {
      if (entry.isDirectory() && !SKIP.has(entry.name)) walk(join(dir, entry.name));
      // The way back of a migration would delete what the way forward created.
      else if (entry.isFile() && /\.sql$/i.test(entry.name) && !/(?:^|[._-])down\.sql$/i.test(entry.name)) found.push(join(dir, entry.name));
    }
  };
  walk(path);
  return found.map((name) => ({ name, text: decode(readFileSync(name)) }));
}

/** SQL Server Management Studio saves scripts as UTF-16. */
export function decode(bytes) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding).decode(bytes);
}
