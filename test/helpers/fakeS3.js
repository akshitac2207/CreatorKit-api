import { S3Client } from '@aws-sdk/client-s3';

// A real S3Client, so presigning works offline, with send() replaced by an in-memory bucket.
export class FakeS3Client extends S3Client {
  constructor() {
    super({ region: 'us-east-1', credentials: { accessKeyId: 'AKIATEST', secretAccessKey: 'secret' } });
    this.objects = new Map(); // key -> size in bytes
    this.calls = [];
  }

  async send(command) {
    const name = command.constructor.name;
    const input = command.input;
    this.calls.push(name);

    if (name === 'HeadObjectCommand') {
      if (!this.objects.has(input.Key)) {
        throw Object.assign(new Error('Not Found'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
      }
      return { ContentLength: this.objects.get(input.Key) };
    }
    if (name === 'PutObjectCommand') {
      this.objects.set(input.Key, Buffer.byteLength(input.Body));
      this.contentTypes ??= new Map();
      this.contentTypes.set(input.Key, input.ContentType);
      return {};
    }
    if (name === 'DeleteObjectCommand') {
      this.objects.delete(input.Key);
      return {};
    }
    if (name === 'DeleteObjectsCommand') {
      for (const { Key } of input.Delete.Objects) this.objects.delete(Key);
      return {};
    }
    if (name === 'ListObjectsV2Command') {
      const keys = [...this.objects.keys()].filter((k) => k.startsWith(input.Prefix ?? ''));
      return { Contents: keys.map((Key) => ({ Key })), IsTruncated: false };
    }
    throw new Error(`FakeS3Client does not handle ${name}`);
  }
}
