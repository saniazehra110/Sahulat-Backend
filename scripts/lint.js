import { readdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const files = [];

function collectJavaScriptFiles(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      collectJavaScriptFiles(filePath);
    } else if (entry.isFile() && filePath.endsWith('.js')) {
      files.push(filePath);
    }
  }
}

collectJavaScriptFiles('src');
collectJavaScriptFiles('tests');

for (const filePath of files) {
  const result = spawnSync(process.execPath, ['--check', filePath], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status || 1;
}

if (!process.exitCode) {
  console.log(`Syntax checked ${files.length} JavaScript files.`);
}
