import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export const PRESIGN_SECONDS = 5 * 60;

// The browser uploads straight to S3 with a short-lived presigned PUT URL.
// Credentials come from the AWS SDK's default chain (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY).
export class S3Storage {
  constructor({ bucket, region, client }) {
    this.kind = 's3';
    this.bucket = bucket;
    this.client = client ?? new S3Client({ region });
  }

  async createUpload({ key, contentType }) {
    const command = new PutObjectCommand({ Bucket: this.bucket, Key: key, ContentType: contentType });
    const url = await getSignedUrl(this.client, command, { expiresIn: PRESIGN_SECONDS });
    return { target: 'direct', method: 'PUT', url, headers: { 'Content-Type': contentType } };
  }

  async stat(key) {
    try {
      const head = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { size: head.ContentLength };
    } catch (err) {
      if (err?.name === 'NotFound' || err?.$metadata?.httpStatusCode === 404) return null;
      throw err;
    }
  }

  /** Keys of the objects under a prefix such as "uploads/<userId>/" (all pages). */
  async list(prefix) {
    const keys = [];
    let token;
    do {
      const page = await this.client.send(
        new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token }),
      );
      for (const item of page.Contents ?? []) keys.push(item.Key);
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);
    return keys;
  }

  /** Deletes every object under a prefix, up to 1000 keys per request. */
  async deletePrefix(prefix) {
    const keys = await this.list(prefix);
    for (let i = 0; i < keys.length; i += 1000) {
      const batch = keys.slice(i, i + 1000).map((Key) => ({ Key }));
      const res = await this.client.send(
        new DeleteObjectsCommand({ Bucket: this.bucket, Delete: { Objects: batch, Quiet: true } }),
      );
      if (res?.Errors?.length) throw new Error(`Could not delete ${res.Errors.length} uploaded files`);
    }
  }

  /** Stores small data (an audio clip) from memory. */
  async write(key, data, contentType) {
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: data, ContentType: contentType }));
  }

  async delete(key) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  /**
   * A presigned POST the browser sends as multipart/form-data (the fields first, the file last).
   * S3 itself enforces the key, the exact Content-Type and the size range, for 5 minutes.
   */
  async createLimitedUpload({ key, contentType, maxBytes }) {
    const { url, fields } = await createPresignedPost(this.client, {
      Bucket: this.bucket,
      Key: key,
      Fields: { 'Content-Type': contentType },
      Conditions: [['content-length-range', 1, maxBytes], ['eq', '$Content-Type', contentType]],
      Expires: PRESIGN_SECONDS,
    });
    return { target: 'direct', method: 'POST', url, fields, headers: {}, maxBytes };
  }

  async createDownloadUrl(key, { seconds }) {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: this.bucket, Key: key }), { expiresIn: seconds });
  }
}
