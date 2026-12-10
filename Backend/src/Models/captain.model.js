import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';

const isValidPointCoordinates = (coords) => {
  if (coords === undefined || coords === null) return true;
  return (
    Array.isArray(coords) &&
    coords.length === 2 &&
    Number.isFinite(coords[0]) &&
    Number.isFinite(coords[1]) &&
    coords[0] >= -180 &&
    coords[0] <= 180 &&
    coords[1] >= -90 &&
    coords[1] <= 90
  );
};

const CaptainSchema = new mongoose.Schema(
  {
    fullname: {
      firstname: {
        type: String,
        required: true,
        trim: true,
        minlength: [3, 'First name must be at least 3 characters long'],
      },
      lastname: {
        type: String,
        trim: true,
        minlength: [3, 'Last name must be at least 3 characters long'],
      },
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      minlength: [5, 'Email must be at least 5 characters long'],
      match: [/^\S+@\S+\.\S+$/, 'Please enter a valid email'],
    },
    phone: {
      type: String,
      trim: true,
      sparse: true,
      unique: true,
    },
    emailVerified: {
      type: Boolean,
      default: false,
    },
    emailVerifiedAt: {
      type: Date,
      default: null,
    },
    identityVerificationStatus: {
      type: String,
      enum: ['pending', 'verified', 'rejected'],
      default: 'pending',
    },
    accountStatus: {
      type: String,
      enum: ['active', 'suspended', 'deleted'],
      default: 'active',
    },
    tokenVersion: {
      type: Number,
      default: 0,
      min: 0,
    },
    password: {
      type: String,
      required: true,
      select: false,
    },
    socketId: {
      type: String,
      default: null,
    },
    status: {
      type: String,
      enum: ['active', 'inactive'],
      default: 'inactive',
    },
    vehicle: {
      color: {
        type: String,
        required: true,
        trim: true,
        minlength: [3, 'Color must be at least 3 characters long'],
      },
      plate: {
        type: String,
        required: true,
        trim: true,
        uppercase: true,
        minlength: [3, 'Plate must be at least 3 characters long'],
      },
      normalizedPlate: {
        type: String,
        trim: true,
        uppercase: true,
        unique: true,
        sparse: true,
      },
      registrationFormat: {
        type: String,
        enum: ['STANDARD', 'BH_SERIES'],
        default: 'STANDARD',
      },
      stateCode: { type: String, trim: true, uppercase: true, default: null },
      rtoCode: { type: String, trim: true, default: null },
      validationLevel: {
        type: String,
        enum: ['FORMAT_VALID', 'STRUCTURAL_VALIDATED', 'OFFICIAL_VERIFIED'],
        default: 'STRUCTURAL_VALIDATED',
      },
      officialVerificationStatus: {
        type: String,
        default: 'OFFICIAL_VERIFICATION_PENDING',
      },
      externalVerificationRef: { type: String, default: null },
      verifiedAt: { type: Date, default: null },
      capacity: {
        type: Number,
        required: true,
        min: [1, 'Capacity must be at least 1'],
        max: [4, 'Capacity cannot exceed 4'],
      },
      vehicleType: {
        type: String,
        required: true,
        enum: ['car', 'bike', 'auto'],
      },
    },
    location: {
      type: {
        type: String,
        enum: ['Point'],
      },
      coordinates: {
        type: [Number],
        default: undefined,
        validate: {
          validator: isValidPointCoordinates,
          message: 'Location coordinates must be [lng, lat] within valid ranges',
        },
      },
    },
    locationUpdatedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

CaptainSchema.methods.generateAuthToken = function () {
  return jwt.sign(
    { _id: this._id, role: 'captain', tokenVersion: Number(this.tokenVersion || 0) },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );
};

CaptainSchema.methods.comparePassword = async function (password) {
  return bcrypt.compare(password, this.password);
};

// Backward-compatible alias for existing callers
CaptainSchema.methods.camparePassword = CaptainSchema.methods.comparePassword;

CaptainSchema.statics.hashpassword = async function (password) {
  return bcrypt.hash(password, 10);
};

CaptainSchema.index({ location: '2dsphere' }, { sparse: true });
CaptainSchema.index({ status: 1, locationUpdatedAt: -1 });

export const CaptainModel = mongoose.model('Captain', CaptainSchema);
