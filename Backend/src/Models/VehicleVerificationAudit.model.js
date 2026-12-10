import mongoose from 'mongoose';

const VehicleVerificationAuditSchema = new mongoose.Schema(
  {
    captain_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Captain', required: true },
    previous_plate: { type: String, default: null },
    new_plate: { type: String, required: true },
    registration_format: { type: String, required: true },
    validation_level: { type: String, required: true },
    official_verification_status: { type: String, required: true },
    provider: { type: String, default: null },
    external_ref: { type: String, default: null },
    actor_role: { type: String, required: true },
    notes: { type: String, default: null },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: false } }
);

VehicleVerificationAuditSchema.index({ captain_id: 1, created_at: -1 });

export const VehicleVerificationAuditModel = mongoose.model(
  'VehicleVerificationAudit',
  VehicleVerificationAuditSchema
);
