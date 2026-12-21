import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { LocalStorage } from '../src/storage/local.js';
import { S3Storage } from '../src/storage/s3.js';

const TMP_ROOT = path.resolve('node_modules/.cache');
let dir;
let local;

before(async () => {
  await mkdir(TMP_ROOT, { recursive: true });
  dir = await mkdtemp(path.join(TMP_ROOT, 'storage-delete-test-'));
  local = new LocalStorage({ dir });
});
after(() => rm(dir, { recursive: true, force: true }));

describe('LocalStorage list and deletePrefix', () => {
  test('lists and deletes only the files under the prefix', async () => {
    await local.write('uploads/u1/a.txt', 'a');
    await local.write('uploads/u1/b.md', 'b');
    await local.write('uploads/u2/c.txt', 'c');

    assert.deepEqual((await local.list('uploads/u1/')).sort(), ['uploads/u1/a.txt', 'uploads/u1/b.md']);
    await local.deletePrefix('uploads/u1/');

    assert.deepEqual(await local.list('uploads/u1/'), []);
    assert.equal(await local.stat('uploads/u1/a.txt'), null);
    assert.deepEqual(await local.list('uploads/u2/'), ['uploads/u2/c.txt']);
  });

  test('a prefix with no files is not an error', async () => {
    assert.deepEqual(await local.list('uploads/nobody/'), []);
    await local.deletePrefix('uploads/nobody/');
  });

  test('refuses a prefix that escapes the storage folder', async () => {
    await assert.rejects(local.deletePrefix('../outside'), /Invalid storage key/);
  });
});

describe('S3Storage list and deletePrefix', () => {
  function fakeClient(pages) {
    const sent = [];
    return {
      sent,
      send: async (command) => {
        sent.push({ name: command.constructor.name, input: command.input });
        if (command.constructor.name === 'ListObjectsV2Command') return pages[command.input.ContinuationToken ?? 'first'];
        return {};
      },
    };
  }

  const pages = {
    first: { Contents: [{ Key: 'uploads/u1/a.txt' }], IsTruncated: true, NextContinuationToken: 'p2' },
    p2: { Contents: [{ Key: 'uploads/u1/b.md' }], IsTruncated: false },
  };

  test('lists every page under the prefix', async () => {
    const client = fakeClient(pages);
    const s3 = new S3Storage({ bucket: 'b', client });
    assert.deepEqual(await s3.list('uploads/u1/'), ['uploads/u1/a.txt', 'uploads/u1/b.md']);
    assert.equal(client.sent[0].input.Prefix, 'uploads/u1/');
  });

  test('deletes the listed objects in one DeleteObjects request', async () => {
    const client = fakeClient(pages);
    await new S3Storage({ bucket: 'b', client }).deletePrefix('uploads/u1/');
    const del = client.sent.find((c) => c.name === 'DeleteObjectsCommand');
    assert.equal(del.input.Bucket, 'b');
    assert.deepEqual(del.input.Delete.Objects, [{ Key: 'uploads/u1/a.txt' }, { Key: 'uploads/u1/b.md' }]);
  });

  test('sends no delete request when there is nothing to delete', async () => {
    const client = fakeClient({ first: { IsTruncated: false } });
    await new S3Storage({ bucket: 'b', client }).deletePrefix('uploads/u1/');
    assert.equal(client.sent.some((c) => c.name === 'DeleteObjectsCommand'), false);
  });

  test('fails when S3 reports a per-object error', async () => {
    const client = fakeClient({ first: { Contents: [{ Key: 'k' }], IsTruncated: false } });
    const send = client.send;
    client.send = async (c) => (c.constructor.name === 'DeleteObjectsCommand' ? { Errors: [{ Key: 'k' }] } : send(c));
    await assert.rejects(new S3Storage({ bucket: 'b', client }).deletePrefix('uploads/u1/'), /Could not delete 1/);
  });
});
