import { cp, rm } from 'node:fs/promises';
import { build } from 'esbuild';

await rm('dist', { recursive: true, force: true });
await cp('site', 'dist', { recursive: true });
await build({
  entryPoints: { 'yt-u': 'src/main.js', site: 'src/site.js' },
  outdir: 'dist',
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'safari16.4',
  loader: { '.css': 'text' },
  legalComments: 'eof',
  logLevel: 'info',
});
