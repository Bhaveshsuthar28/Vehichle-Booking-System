import mongoose from 'mongoose';

const PasswordResetOtpSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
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
    reset_token_hash: {
      type: String,
      default: null,
    },
    expires_at: {
      type: Date,
      required: true,
    },
    reset_expires_at: {
      type: Date,
      default: null,
    },
    attempts: {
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

PasswordResetOtpSchema.index({ email: 1, account_type: 1 }, { unique: true });
PasswordResetOtpSchema.index({ expires_at: 1 });

export const PasswordResetOtpModel = mongoose.model(
  'PasswordResetOtp',
  PasswordResetOtpSchema
);
