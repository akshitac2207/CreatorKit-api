import { Schema, model } from 'mongoose';

const calendarEntrySchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    postId: { type: Schema.Types.ObjectId, ref: 'Post', required: true },
    scheduledAt: { type: Date, required: true },
    reminderAt: { type: Date },
  },
  { timestamps: true, collection: 'calendarEntries' },
);

// Calendar range queries per user.
calendarEntrySchema.index({ userId: 1, scheduledAt: 1 });

export default model('CalendarEntry', calendarEntrySchema);
