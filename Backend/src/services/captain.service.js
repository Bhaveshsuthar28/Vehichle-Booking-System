import { CaptainModel } from '../Models/captain.model.js';
import { AppError } from '../utils/AppError.js';

export const createCaptain = async ({
  firstname,
  lastname,
  email,
  phone = null,
  password,
  color,
  plate,
  capacity,
  vehicleType,
}) => {
  if (!firstname || !email || !password || !color || !plate || !capacity || !vehicleType) {
    throw new AppError(400, 'All required captain and vehicle fields must be provided', 'MISSING_FIELDS');
  }

  const captain = await CaptainModel.create({
    fullname: {
      firstname,
      ...(lastname ? { lastname } : {}),
    },
    email,
    ...(phone ? { phone } : {}),
    password,
    vehicle: {
      color,
      plate,
      capacity,
      vehicleType,
    },
  });

  return captain;
};
