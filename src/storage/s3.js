import { HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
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
}
