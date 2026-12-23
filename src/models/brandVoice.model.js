import { Schema, model } from 'mongoose';

// How the creator writes: english, or Hindi / Telugu in Roman letters (hinglish, tenglish) or in their own script.
export const CONTENT_STYLES = ['english', 'hinglish', 'tenglish', 'hindi_script', 'telugu_script'];
export const DEFAULT_CONTENT_STYLE = 'english';

// One per user; snapshotted into plan and repurpose jobs so every agent prompt gets it.
const brandVoiceSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    tone: { type: String, default: '' },
    samplePhrases: { type: [String], default: [] },
    wordsToAvoid: { type: [String], default: [] },
    contentStyle: { type: String, enum: CONTENT_STYLES, default: DEFAULT_CONTENT_STYLE },
  },
  { timestamps: true, collection: 'brandVoices' },
);

export default model('BrandVoice', brandVoiceSchema);
