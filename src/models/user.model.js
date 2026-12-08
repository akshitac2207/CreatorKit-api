import { Schema, model } from 'mongoose';

const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    niche: { type: String },
    goal: { type: String },
    platforms: { type: [String], default: [] },
  },
  { timestamps: true, collection: 'users' },
);

export default model('User', userSchema);
