import mongoose from 'mongoose';

const RideSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'user',
      required: true,
    },
    captain: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Captain',
    },
    pickup: {
      type: String,
      required: true,
      trim: true,
    },
    destination: {
      type: String,
      required: true,
      trim: true,
    },
    pickupCoords: {
      lat: { type: Number },
      lng: { type: Number },
    },
    destinationCoords: {
      lat: { type: Number },
      lng: { type: Number },
    },
    vehicleType: {
      type: String,
      enum: ['car', 'bike', 'auto'],
    },
    fare: {
      type: Number,
      required: true,
      min: [0, 'Fare must be non-negative'],
    },
    passengerCount: {
      type: Number,
      default: 1,
      min: 1,
      max: 4,
    },
    fareQuoteId: { type: String, default: null },
    pricingVersion: { type: Number, default: null },
    cityCode: { type: String, default: null },
    fareBreakdown: { type: mongoose.Schema.Types.Mixed, default: null },
    waitingChargePaise: { type: Number, default: 0 },
    cancellationFeePaise: { type: Number, default: 0 },
    arrivedAt: { type: Date, default: null },
    lastLocationSeq: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ['pending', 'accepted', 'ongoing', 'completed', 'cancelled', 'no_captain_found'],
      default: 'pending',
    },
    durations: {
      type: Number,
      min: 0,
    },
    distance: {
      type: Number,
      min: 0,
    },
    rejectedCaptains: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Captain',
      },
    ],
    idempotencyKey: {
      type: String,
      trim: true,
    },
    paymentID: {
      type: String,
    },
    orderID: {
      type: String,
    },
    signature: {
      type: String,
    },
    otp: {
      type: String,
      select: false,
      required: true,
    },
    otpAttempts: {
      type: Number,
      default: 0,
      select: false,
    },
    otpLockedUntil: {
      type: Date,
      default: null,
      select: false,
    },
    cancelledBy: {
      type: String,
      enum: ['user', 'captain'],
    },
    cancellationReason: {
      type: String,
      trim: true,
      maxlength: 300,
    },
    acceptedAt: { type: Date },
    startedAt: { type: Date },
    completedAt: { type: Date },
    cancelledAt: { type: Date },
  },
  {
    timestamps: true,
  }
);

RideSchema.index({ user: 1, status: 1 });
RideSchema.index({ captain: 1, status: 1 });
RideSchema.index({ createdAt: -1 });
RideSchema.index({ user: 1, createdAt: -1 });
RideSchema.index({ captain: 1, createdAt: -1 });
RideSchema.index(
  { user: 1, idempotencyKey: 1 },
  {
    unique: true,
    partialFilterExpression: { idempotencyKey: { $type: 'string' } },
  }
);

export const RideModel = mongoose.model('Ride', RideSchema);
