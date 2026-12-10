import { Schema, model } from 'mongoose';

export const POST_STATUSES = ['draft', 'scheduled', 'published'];

const postSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    jobId: { type: Schema.Types.ObjectId, ref: 'Job' },
    idea: { type: String },
    hook: { type: String },
    script: { type: String },
    caption: { type: String },
    hashtags: { type: [String], default: [] },
    // Short text for the video thumbnail, written by the Caption agent (up to 3).
    thumbnailIdeas: { type: [String], default: [] },
    status: { type: String, enum: POST_STATUSES, default: 'draft' },
  },
  { timestamps: true, collection: 'posts' },
);

export default model('Post', postSchema);
