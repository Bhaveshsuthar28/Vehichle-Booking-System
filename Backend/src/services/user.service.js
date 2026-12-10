import { userModel } from '../Models/user.model.js';
import { AppError } from '../utils/AppError.js';

export const CreateUser = async ({ firstname, lastname, email, phone = null, password }) => {
  if (!firstname || !email || !password) {
    throw new AppError(400, 'Firstname, email, and password are required', 'MISSING_FIELDS');
  }

  const user = await userModel.create({
    fullname: {
      firstname,
      ...(lastname ? { lastname } : {}),
    },
    email,
    ...(phone ? { phone } : {}),
    password,
  });

  return user;
};
