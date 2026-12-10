import mongoose from 'mongoose';

const EmailOtpVerificationSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    account_type: {
      type: String,
      required: true,
      enum: ['user', 'captain'],
    },
    otp_hash: {
      type: String,
      required: true,
    },
    pending_payload: {
      type: mongoose.Schema.Types.Mixed,
      required: true,
    },
    expires_at: {
      type: Date,
      required: true,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    resend_count: {
      type: Number,
      default: 0,
      min: 0,
    },
    send_window_count: {
      type: Number,
      default: 1,
      min: 0,
    },
    send_window_started_at: {
      type: Date,
      default: Date.now,
    },
    last_sent_at: {
      type: Date,
      default: Date.now,
    },
    verified_at: {
      type: Date,
      default: null,
    },
    consumed_at: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

EmailOtpVerificationSchema.index({ email: 1, account_type: 1 });
EmailOtpVerificationSchema.index({ expires_at: 1 });

export const EmailOtpVerificationModel = mongoose.model(
  'EmailOtpVerification',
  EmailOtpVerificationSchema
);
