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

const userSchema = new mongoose.Schema(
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

userSchema.methods.generateAuthToken = function () {
  return jwt.sign(
    { _id: this._id, role: 'user', tokenVersion: Number(this.tokenVersion || 0) },
    process.env.JWT_SECRET,
    { expiresIn: '24h' }
  );
};

userSchema.methods.comparePassword = async function (password) {
  return bcrypt.compare(password, this.password);
};

// Backward-compatible alias for existing callers
userSchema.methods.camparePassword = userSchema.methods.comparePassword;

userSchema.statics.hashpassword = async function (password) {
  return bcrypt.hash(password, 10);
};

export const userModel = mongoose.model('user', userSchema);
