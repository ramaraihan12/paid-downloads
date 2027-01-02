// Writes what Terraform uploads to AWS: the Lambda function in one file, and the papers.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { papers } from '../src/lib/catalog';
import { paperPdf } from '../src/lib/paper-pdf';

await rm('dist', { recursive: true, force: true });
await build({
  entryPoints: ['src/worker/index.ts'],
  outfile: 'dist/worker/index.mjs',
  bundle: true,
  minify: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  // The CommonJS builds call require() for Node's own modules, which an ES module does not have.
  mainFields: ['module', 'main'],
});

await mkdir('dist/products');
for (const paper of papers) await writeFile(`dist/products/${paper.slug}.pdf`, paperPdf(paper));
