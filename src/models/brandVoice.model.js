import { Schema, model } from 'mongoose';

// One per user; snapshotted into plan and repurpose jobs so every agent prompt gets it.
const brandVoiceSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    tone: { type: String, default: '' },
    samplePhrases: { type: [String], default: [] },
    wordsToAvoid: { type: [String], default: [] },
  },
  { timestamps: true, collection: 'brandVoices' },
);

export default model('BrandVoice', brandVoiceSchema);
