// @ts-check
// Bundles the extension. Default = production build (single-shot).
// Pass --watch for a rebuild-on-change dev loop.
const esbuild = require('esbuild');

const watch = process.argv.includes('--watch');
const production = !watch;

/** @type {import('esbuild').BuildOptions} */
const shared = {
    entryPoints: ['src/extension.ts'],
    bundle: true,
    external: ['vscode'],
    format: 'cjs',
    minify: production,
    sourcemap: !production,
    platform: 'node',
    target: 'node18',
    outfile: 'dist/extension.js',
    logLevel: 'info',
};

if (watch) {
    esbuild
        .context(shared)
        .then((c) => c.watch())
        .then(() => console.log('watching for changes...'))
        .catch((e) => {
            console.error(e);
            process.exit(1);
        });
} else {
    esbuild.buildSync(shared);
}