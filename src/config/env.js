import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Repo-root local-storage/ (a stand-in for the S3 bucket), shared with agents/.
const DEFAULT_UPLOAD_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../local-storage');

// Getters read process.env on access, so tests can set variables before use.
export const env = {
  get nodeEnv() {
    return process.env.NODE_ENV ?? 'development';
  },
  get port() {
    return Number(process.env.PORT) || 4000;
  },
  get mongoUri() {
    return process.env.MONGODB_URI;
  },
  get jwtSecret() {
    return process.env.JWT_SECRET;
  },
  get jwtExpiresIn() {
    return process.env.JWT_EXPIRES_IN ?? '7d';
  },
  // Browser origins allowed to call the API (CORS), from a comma-separated CORS_ORIGIN.
  // "*" is ignored: only origins named in the list are allowed.
  get corsOrigins() {
    const origins = (process.env.CORS_ORIGIN ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter((origin) => origin && origin !== '*');
    return origins.length ? origins : ['http://localhost:5173'];
  },
  // Uploads go to S3 when S3_BUCKET is set, otherwise to a local folder.
  get s3Bucket() {
    return process.env.S3_BUCKET || null;
  },
  get awsRegion() {
    return process.env.AWS_REGION || 'us-east-1';
  },
  get uploadDir() {
    return process.env.LOCAL_UPLOAD_DIR || DEFAULT_UPLOAD_DIR;
  },
};

export function assertEnv() {
  const missing = ['MONGODB_URI', 'JWT_SECRET'].filter((key) => !process.env[key]);
  if (missing.length) {
    throw new Error(`Missing env: ${missing.join(', ')}. Copy .env.example to .env and fill it in.`);
  }
}
