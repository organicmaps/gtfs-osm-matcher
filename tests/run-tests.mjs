import { build } from 'esbuild';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const directory = await mkdtemp(join(tmpdir(), 'osm-tests-'));
try {
    const tests = (await readdir('tests')).filter(name => name.endsWith('.test.ts'));
    const outfile = join(directory, 'tests.mjs');
    await build({
        stdin: {
            contents: tests.map(name => `import ${JSON.stringify('./' + name)};`).join('\n'),
            resolveDir: join(process.cwd(), 'tests'),
        },
        bundle: true, platform: 'node', format: 'esm', outfile,
        define: { 'import.meta.env.DEV': 'false' },
    });
    process.exitCode = spawnSync(process.execPath, [outfile], { stdio: 'inherit' }).status ?? 1;
} finally {
    await rm(directory, { recursive: true, force: true });
}
