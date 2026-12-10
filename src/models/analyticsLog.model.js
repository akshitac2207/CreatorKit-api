import { Schema, model } from 'mongoose';

const count = {
  type: Number,
  required: true,
  min: 0,
  validate: { validator: Number.isInteger, message: '{PATH} must be a whole number' },
};

// Results a creator logged by hand for one post; several logs per post over time.
const analyticsLogSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    postId: { type: Schema.Types.ObjectId, ref: 'Post', required: true },
    views: count,
    likes: count,
    comments: count,
    notes: { type: String },
    loggedAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true, collection: 'analyticsLogs' },
);

analyticsLogSchema.index({ userId: 1, loggedAt: -1 });
analyticsLogSchema.index({ userId: 1, postId: 1, loggedAt: -1 });

export default model('AnalyticsLog', analyticsLogSchema);
