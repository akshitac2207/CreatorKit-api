import { Schema, model } from 'mongoose';

const inviteCodeSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    maxUses: { type: Number, required: true, min: 1 },
    usedCount: { type: Number, default: 0, min: 0 },
    active: { type: Boolean, default: true },
    note: { type: String, default: '' },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: 'inviteCodes' },
);

export default model('InviteCode', inviteCodeSchema);
