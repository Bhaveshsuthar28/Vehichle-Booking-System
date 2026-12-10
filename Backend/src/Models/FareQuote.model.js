import mongoose from 'mongoose';

const FareQuoteSchema = new mongoose.Schema(
  {
    passenger_id: { type: String, required: true, index: true },
    city_code: { type: String, required: true },
    config_version: { type: Number, required: true },
    vehicle_type: { type: String, required: true, enum: ['bike', 'auto', 'car'] },
    passenger_count: { type: Number, required: true, min: 1, max: 4 },
    pickup_address: { type: String, required: true },
    destination_address: { type: String, required: true },
    pickup_coords: { lat: Number, lng: Number },
    dest_coords: { lat: Number, lng: Number },
    distance_km: { type: Number, required: true },
    duration_min: { type: Number, required: true },
    currency: { type: String, default: 'INR' },
    breakdown: { type: mongoose.Schema.Types.Mixed, required: true },
    final_fare_paise: { type: Number, required: true, min: 0 },
    expires_at: { type: Date, required: true },
    consumed_at: { type: Date, default: null },
  },
  { timestamps: { createdAt: 'created_at', updatedAt: false } }
);

export const FareQuoteModel = mongoose.model('FareQuote', FareQuoteSchema);
