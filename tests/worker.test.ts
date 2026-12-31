import { execFile, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { PDFDocument } from 'pdf-lib';
import { afterEach, expect, test, vi } from 'vitest';
import { papers } from '@/lib/catalog';
import { paperPdf } from '@/lib/paper-pdf';
import { presignCopy } from '@/lib/storage';
import { handler } from '@/worker';

const first = '0b9a4a52-3a0e-4d0b-8f39-6f5f4d1c2e01';
const second = '0b9a4a52-3a0e-4d0b-8f39-6f5f4d1c2e02';
const bundled = '0b9a4a52-3a0e-4d0b-8f39-6f5f4d1c2e03';

afterEach(() => {
  vi.restoreAllMocks();
});

const record = (messageId: string, body: unknown) => ({ messageId, body: JSON.stringify(body) });

async function subject(orderId: string) {
  const file = await fetch((await presignCopy(orderId))!);
  return (await PDFDocument.load(await file.bytes())).getSubject();
}

test('one bad message does not hold up the others, and the log does not repeat it', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const result = await handler({
    Records: [
      record('good-1', { orderId: first, paper: 'isometric' }),
      record('bad-paper', { orderId: first, paper: 'secret-paper' }),
      { messageId: 'bad-json', body: 'secret-text' },
      record('good-2', { orderId: second, paper: 'staff' }),
    ],
  });
  const failed = result.batchItemFailures.map(({ itemIdentifier }) => itemIdentifier);
  expect(failed.sort()).toEqual(['bad-json', 'bad-paper']);
  expect(await subject(first)).toBe(`Order ${first}`);
  expect(await subject(second)).toBe(`Order ${second}`);

  const logged = log.mock.calls.flat().join(' ');
  expect(logged).toContain('bad-json');
  expect(logged).toContain('SyntaxError');
  expect(logged).not.toContain('secret');
});

async function build() {
  execSync('pnpm build:aws', { stdio: 'pipe' });
  const names = (await readdir('dist', { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).replaceAll('\\', '/'))
    .sort();
  const files = names.map(async (name) => {
    const hash = createHash('sha256').update(await readFile(name));
    return [name, hash.digest('hex')] as const;
  });
  return Object.fromEntries(await Promise.all(files));
}

test('the files for AWS are complete, the same every time, and the bundle runs alone', async () => {
  const files = await build();
  expect(Object.keys(files)).toEqual([
    ...papers.map(({ slug }) => `dist/products/${slug}.pdf`).sort(),
    'dist/worker/index.mjs',
  ]);
  expect(await readFile('dist/products/staff.pdf', 'utf8')).toBe(paperPdf(papers[4]!));
  expect(await build()).toEqual(files);

  // Away from the repository, so a package left out of the bundle cannot be found by accident.
  const folder = await mkdtemp(join(tmpdir(), 'worker-'));
  try {
    const bundle = join(folder, 'index.mjs');
    await copyFile('dist/worker/index.mjs', bundle);
    const event = { Records: [record('good', { orderId: bundled, paper: 'hexagon' })] };
    const script = `const { handler } = await import(${JSON.stringify(pathToFileURL(bundle).href)});
      console.log(JSON.stringify(await handler(${JSON.stringify(event)})));`;
    const run = promisify(execFile);
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], {
      cwd: folder,
    });
    expect(JSON.parse(stdout)).toEqual({ batchItemFailures: [] });
    expect(await subject(bundled)).toBe(`Order ${bundled}`);
  } finally {
    await rm(folder, { recursive: true });
  }
}, 60_000);
