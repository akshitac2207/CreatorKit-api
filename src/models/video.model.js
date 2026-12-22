import { Schema, model } from 'mongoose';

export const VIDEO_STATUSES = ['pending', 'ready'];

// Seconds the document outlives expiresAt. The cleanup job deletes the stored files of
// expired videos (every 6 hours); the TTL index then removes any document it missed.
export const VIDEO_TTL_GRACE_SECONDS = 24 * 60 * 60;

const videoSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    key: { type: String, required: true },
    thumbKey: { type: String, default: null },
    contentType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    durationSeconds: { type: Number, default: null },
    status: { type: String, enum: VIDEO_STATUSES, default: 'pending' },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, collection: 'videos' },
);

videoSchema.index({ expiresAt: 1 }, { expireAfterSeconds: VIDEO_TTL_GRACE_SECONDS });

export default model('Video', videoSchema);
