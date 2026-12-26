import { build } from 'esbuild';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const directory = await mkdtemp(join(tmpdir(), 'webui-tests-'));
try {
    const tests = (await readdir('tests')).filter(name => name.endsWith('.test.ts'));
    await build({
        entryPoints: tests.map(name => join('tests', name)),
        bundle: true, platform: 'node', format: 'esm', outdir: directory, outExtension: { '.js': '.mjs' },
        define: { 'import.meta.env.DEV': 'false' },
    });
    const bundledTests = tests.map(name => join(directory, name.replace(/\.ts$/, '.mjs')));
    process.exitCode = spawnSync(process.execPath, ['--test', ...bundledTests], { stdio: 'inherit' }).status ?? 1;
} finally {
    await rm(directory, { recursive: true, force: true });
}
