import { validationResult } from 'express-validator';
import { getStorageClient } from '../database/health/db-health.service.js';
import { pgCaptainRepository } from '../database/repositories/pg.repositories.js';
import { CaptainModel } from '../Models/captain.model.js';
import { VehicleVerificationAuditModel } from '../Models/VehicleVerificationAudit.model.js';
import {
  assertValidIndianPlateOrThrow,
  OFFICIAL_VERIFICATION_STATUS,
  validateIndianVehicleRegistration,
  verifyWithOfficialVehicleProvider,
} from '../services/vehicleValidation.service.js';
import { AppError } from '../utils/AppError.js';

export const validateVehicleRegistrationController = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { registrationNumber, checkOfficial = false } = req.body;
    const validation = validateIndianVehicleRegistration(registrationNumber);

    let duplicateRegistered = false;
    if (validation.valid && validation.normalizedPlate) {
      duplicateRegistered =
        getStorageClient() === 'postgres'
          ? await pgCaptainRepository.checkNormalizedPlateExists(validation.normalizedPlate)
          : Boolean(
              await CaptainModel.findOne({
                $or: [
                  { 'vehicle.normalizedPlate': validation.normalizedPlate },
                  { 'vehicle.plate': validation.normalizedPlate },
                ],
              })
                .select('_id')
                .lean()
            );
    }

    let official = null;
    if (validation.valid && checkOfficial) {
      official = await verifyWithOfficialVehicleProvider({
        normalizedPlate: validation.normalizedPlate,
      });
    }

    return res.status(200).json({
      ...validation,
      duplicateRegistered,
      ...(official ? { officialVerification: official } : {}),
    });
  } catch (error) {
    return next(error);
  }
};

export const upsertCaptainVehicleController = async (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ status: 'error', errors: errors.array() });
  }

  try {
    const { registrationNumber, color = null, reason = 'Captain vehicle registration update' } = req.body;
    const validationResultParsed = assertValidIndianPlateOrThrow(registrationNumber);
    const officialResult = await verifyWithOfficialVehicleProvider({
      normalizedPlate: validationResultParsed.normalizedPlate,
    });

    if (getStorageClient() === 'postgres') {
      const result = await pgCaptainRepository.updateVehicleRegistration({
        captainPublicId: String(req.captain._id),
        plate: validationResultParsed.normalizedPlate,
        color,
        validationResult: validationResultParsed,
        officialResult,
        reason,
      });
      return res.status(200).json({
        status: 'ok',
        ...result,
        officialVerification: officialResult,
      });
    }

    const current = await CaptainModel.findById(req.captain._id);
    if (!current) {
      throw new AppError(404, 'Captain account not found', 'ACCOUNT_NOT_FOUND');
    }

    const duplicate = await CaptainModel.findOne({
      _id: { $ne: current._id },
      $or: [
        { 'vehicle.normalizedPlate': validationResultParsed.normalizedPlate },
        { 'vehicle.plate': validationResultParsed.normalizedPlate },
      ],
    })
      .select('_id')
      .lean();
    if (duplicate) {
      throw new AppError(
        409,
        'Vehicle registration number is already registered to another account',
        'PLATE_EXISTS'
      );
    }

    const prevPlate = current.vehicle?.normalizedPlate || current.vehicle?.plate || null;
    current.vehicle.plate = validationResultParsed.normalizedPlate;
    current.vehicle.normalizedPlate = validationResultParsed.normalizedPlate;
    current.vehicle.registrationFormat = validationResultParsed.registrationFormat;
    current.vehicle.stateCode = validationResultParsed.stateCode || null;
    current.vehicle.rtoCode = validationResultParsed.rtoCode || null;
    current.vehicle.validationLevel =
      officialResult.validationLevel || validationResultParsed.validationLevel;
    current.vehicle.officialVerificationStatus =
      officialResult.officialVerificationStatus || OFFICIAL_VERIFICATION_STATUS.PENDING;
    current.vehicle.externalVerificationRef = officialResult.externalRef || null;
    current.vehicle.verifiedAt = officialResult.verified ? new Date() : null;
    if (color && color.trim().length >= 3) {
      current.vehicle.color = color.trim();
    }
    await current.save();

    await VehicleVerificationAuditModel.create({
      captain_id: current._id,
      previous_plate: prevPlate,
      new_plate: validationResultParsed.normalizedPlate,
      registration_format: validationResultParsed.registrationFormat,
      validation_level: current.vehicle.validationLevel,
      official_verification_status: current.vehicle.officialVerificationStatus,
      provider: officialResult.provider || null,
      external_ref: officialResult.externalRef || null,
      actor_role: 'captain',
      notes: reason,
    });

    const auditHistory = await VehicleVerificationAuditModel.find({ captain_id: current._id })
      .sort({ created_at: -1 })
      .limit(20)
      .lean();

    return res.status(200).json({
      status: 'ok',
      vehicle: current.vehicle,
      verificationStatus: current.identityVerificationStatus || 'pending',
      officialVerificationStatus: current.vehicle.officialVerificationStatus,
      validationLevel: current.vehicle.validationLevel,
      auditHistory,
      officialVerification: officialResult,
    });
  } catch (error) {
    return next(error);
  }
};

export const getVehicleVerificationStatusController = async (req, res, next) => {
  try {
    if (getStorageClient() === 'postgres') {
      const status = await pgCaptainRepository.getVehicleVerificationStatus(String(req.captain._id));
      return res.status(200).json(status);
    }

    const current = await CaptainModel.findById(req.captain._id).lean();
    if (!current) {
      throw new AppError(404, 'Captain account not found', 'ACCOUNT_NOT_FOUND');
    }
    const auditHistory = await VehicleVerificationAuditModel.find({ captain_id: current._id })
      .sort({ created_at: -1 })
      .limit(20)
      .lean();

    return res.status(200).json({
      vehicle: current.vehicle,
      verificationStatus: current.identityVerificationStatus || 'pending',
      officialVerificationStatus:
        current.vehicle?.officialVerificationStatus || OFFICIAL_VERIFICATION_STATUS.PENDING,
      validationLevel: current.vehicle?.validationLevel || 'STRUCTURAL_VALIDATED',
      auditHistory,
    });
  } catch (error) {
    return next(error);
  }
};
