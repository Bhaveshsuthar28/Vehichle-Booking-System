import { AppError } from '../utils/AppError.js';

export const VEHICLE_VALIDATION_DATASET_VERSION = '2026.1-IN';

export const VALIDATION_LEVELS = Object.freeze({
  FORMAT_VALID: 'FORMAT_VALID',
  STRUCTURAL_VALIDATED: 'STRUCTURAL_VALIDATED',
  OFFICIAL_VERIFIED: 'OFFICIAL_VERIFIED',
});

export const OFFICIAL_VERIFICATION_STATUS = Object.freeze({
  PENDING: 'OFFICIAL_VERIFICATION_PENDING',
  VERIFIED: 'OFFICIAL_VERIFIED',
  UNAVAILABLE: 'OFFICIAL_VERIFICATION_UNAVAILABLE',
  FAILED: 'OFFICIAL_VERIFICATION_FAILED',
});

/**
 * Maintained Indian State & Union Territory Vehicle Registration Codes (MoRTH / CMVR)
 * Includes current 28 States, 8 Union Territories, and recognized legacy prefixes.
 */
export const INDIA_STATE_UT_REGISTRY = Object.freeze({
  AN: { name: 'Andaman and Nicobar Islands', minRto: 1, maxRto: 99 },
  AP: { name: 'Andhra Pradesh', minRto: 1, maxRto: 99 },
  AR: { name: 'Arunachal Pradesh', minRto: 1, maxRto: 99 },
  AS: { name: 'Assam', minRto: 1, maxRto: 99 },
  BR: { name: 'Bihar', minRto: 1, maxRto: 99 },
  CG: { name: 'Chhattisgarh', minRto: 1, maxRto: 99 },
  CH: { name: 'Chandigarh', minRto: 1, maxRto: 99 },
  DD: { name: 'Dadra and Nagar Haveli and Daman and Diu', minRto: 1, maxRto: 99 },
  DL: { name: 'Delhi', minRto: 1, maxRto: 99 },
  DN: { name: 'Dadra and Nagar Haveli (Legacy)', minRto: 1, maxRto: 99 },
  GA: { name: 'Goa', minRto: 1, maxRto: 99 },
  GJ: { name: 'Gujarat', minRto: 1, maxRto: 99 },
  HP: { name: 'Himachal Pradesh', minRto: 1, maxRto: 99 },
  HR: { name: 'Haryana', minRto: 1, maxRto: 99 },
  JH: { name: 'Jharkhand', minRto: 1, maxRto: 99 },
  JK: { name: 'Jammu and Kashmir', minRto: 1, maxRto: 99 },
  KA: { name: 'Karnataka', minRto: 1, maxRto: 99 },
  KL: { name: 'Kerala', minRto: 1, maxRto: 99 },
  LA: { name: 'Ladakh', minRto: 1, maxRto: 99 },
  LD: { name: 'Lakshadweep', minRto: 1, maxRto: 99 },
  MH: { name: 'Maharashtra', minRto: 1, maxRto: 99 },
  ML: { name: 'Meghalaya', minRto: 1, maxRto: 99 },
  MN: { name: 'Manipur', minRto: 1, maxRto: 99 },
  MP: { name: 'Madhya Pradesh', minRto: 1, maxRto: 99 },
  MZ: { name: 'Mizoram', minRto: 1, maxRto: 99 },
  NL: { name: 'Nagaland', minRto: 1, maxRto: 99 },
  OD: { name: 'Odisha', minRto: 1, maxRto: 99 },
  OR: { name: 'Odisha (Legacy)', minRto: 1, maxRto: 99 },
  PB: { name: 'Punjab', minRto: 1, maxRto: 99 },
  PY: { name: 'Puducherry', minRto: 1, maxRto: 99 },
  RJ: { name: 'Rajasthan', minRto: 1, maxRto: 99 },
  SK: { name: 'Sikkim', minRto: 1, maxRto: 99 },
  TN: { name: 'Tamil Nadu', minRto: 1, maxRto: 99 },
  TR: { name: 'Tripura', minRto: 1, maxRto: 99 },
  TS: { name: 'Telangana', minRto: 1, maxRto: 99 },
  TG: { name: 'Telangana (TG Series)', minRto: 1, maxRto: 99 },
  UA: { name: 'Uttarakhand (Legacy)', minRto: 1, maxRto: 99 },
  UK: { name: 'Uttarakhand', minRto: 1, maxRto: 99 },
  UP: { name: 'Uttar Pradesh', minRto: 1, maxRto: 99 },
  WB: { name: 'West Bengal', minRto: 1, maxRto: 99 },
});

const BH_SERIES_REGEX = /^(\d{2})BH(\d{4})([A-Z]{1,2})$/;
const STANDARD_INDIA_REGEX = /^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/;

export const normalizeVehicleRegistration = (rawInput) => {
  if (typeof rawInput !== 'string') return '';
  return rawInput.trim().toUpperCase().replace(/[\s-]+/g, '');
};

/**
 * Validates Standard State/UT and Bharat Series (BH) Indian vehicle registrations.
 * Clearly separates Level 1 (Format), Level 2 (Structural/State Registry), and Level 3 (Official API).
 */
export const validateIndianVehicleRegistration = (rawInput) => {
  if (typeof rawInput !== 'string' || !rawInput.trim()) {
    return {
      valid: false,
      code: 'MISSING_REGISTRATION',
      message: 'Vehicle registration number is required.',
      normalizedPlate: '',
      validationLevel: null,
      officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.PENDING,
    };
  }

  const trimmedUpper = rawInput.trim().toUpperCase();
  if (/[^A-Z0-9\s-]/.test(trimmedUpper)) {
    return {
      valid: false,
      code: 'INVALID_CHARACTERS',
      message: 'Only letters, numbers, spaces, and hyphens are permitted in registration numbers.',
      normalizedPlate: normalizeVehicleRegistration(trimmedUpper),
      validationLevel: null,
      officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.PENDING,
    };
  }

  const normalizedPlate = normalizeVehicleRegistration(trimmedUpper);

  // Check BH-Series first (YY BH #### XX)
  const bhMatch = normalizedPlate.match(BH_SERIES_REGEX);
  if (bhMatch) {
    const [, yyStr, numStr, seriesStr] = bhMatch;
    const yy = Number(yyStr);
    const num = Number(numStr);
    const maxYear2Digit = (new Date().getFullYear() % 100) + 2;

    if (yy < 21 || yy > maxYear2Digit) {
      return {
        valid: false,
        code: 'INVALID_BH_YEAR',
        message: `BH-series registration year (${yyStr}) is outside valid Bharat Series range (21–${maxYear2Digit}).`,
        normalizedPlate,
        registrationFormat: 'BH_SERIES',
        validationLevel: null,
        officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.PENDING,
      };
    }

    if (num < 1 || num > 9999) {
      return {
        valid: false,
        code: 'INVALID_REGISTRATION_NUMBER',
        message: 'BH-series numeric identifier must be between 0001 and 9999.',
        normalizedPlate,
        registrationFormat: 'BH_SERIES',
        validationLevel: VALIDATION_LEVELS.FORMAT_VALID,
        officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.PENDING,
      };
    }

    if (/[IO]/.test(seriesStr)) {
      return {
        valid: false,
        code: 'INVALID_BH_SERIES_LETTERS',
        message: 'BH-series alphabet suffix cannot contain letters I or O per MoRTH rules.',
        normalizedPlate,
        registrationFormat: 'BH_SERIES',
        validationLevel: VALIDATION_LEVELS.FORMAT_VALID,
        officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.PENDING,
      };
    }

    return {
      valid: true,
      normalizedPlate,
      formattedPlate: `${yyStr} BH ${numStr} ${seriesStr}`,
      registrationFormat: 'BH_SERIES',
      stateCode: 'BH',
      stateName: 'Bharat Series (All-India)',
      rtoCode: yyStr,
      series: seriesStr,
      numberPart: numStr,
      datasetVersion: VEHICLE_VALIDATION_DATASET_VERSION,
      validationLevel: VALIDATION_LEVELS.STRUCTURAL_VALIDATED,
      officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.PENDING,
      statusMessage: 'Registration format validated — official vehicle verification pending.',
    };
  }

  // Catch malformed BH-series attempts starting with digits+BH
  if (/^\d{2}BH/.test(normalizedPlate) || /^\d+BH/.test(normalizedPlate)) {
    return {
      valid: false,
      code: 'MALFORMED_BH_SERIES',
      message: 'Malformed BH-series registration. Expected format: YY BH #### XX (e.g., 22BH1234AA).',
      normalizedPlate,
      registrationFormat: 'BH_SERIES',
      validationLevel: null,
      officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.PENDING,
    };
  }

  // Standard Indian registration format: STATE + RTO + SERIES + NUMBER
  const stdMatch = normalizedPlate.match(STANDARD_INDIA_REGEX);
  if (!stdMatch) {
    return {
      valid: false,
      code: 'INVALID_REGISTRATION_FORMAT',
      message: 'Enter a valid Indian registration number (e.g., GJ01AB1234 or 22BH1234AA).',
      normalizedPlate,
      registrationFormat: 'STANDARD',
      validationLevel: null,
      officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.PENDING,
    };
  }

  const [, stateCode, rtoCode, series, numberPart] = stdMatch;
  const stateInfo = INDIA_STATE_UT_REGISTRY[stateCode];
  if (!stateInfo) {
    return {
      valid: false,
      code: 'INVALID_STATE_CODE',
      message: `Unknown Indian State/UT registration prefix "${stateCode}".`,
      normalizedPlate,
      registrationFormat: 'STANDARD',
      stateCode,
      validationLevel: VALIDATION_LEVELS.FORMAT_VALID,
      officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.PENDING,
    };
  }

  const rtoNum = Number(rtoCode);
  if (!Number.isInteger(rtoNum) || rtoNum < stateInfo.minRto || rtoNum > stateInfo.maxRto) {
    return {
      valid: false,
      code: 'INVALID_RTO_CODE',
      message: `RTO code "${rtoCode}" is invalid for ${stateInfo.name}.`,
      normalizedPlate,
      registrationFormat: 'STANDARD',
      stateCode,
      validationLevel: VALIDATION_LEVELS.FORMAT_VALID,
      officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.PENDING,
    };
  }

  const vehNum = Number(numberPart);
  if (!Number.isInteger(vehNum) || vehNum < 1 || vehNum > 9999) {
    return {
      valid: false,
      code: 'INVALID_REGISTRATION_NUMBER',
      message: 'Vehicle registration number digits must be between 1 and 9999.',
      normalizedPlate,
      registrationFormat: 'STANDARD',
      stateCode,
      validationLevel: VALIDATION_LEVELS.FORMAT_VALID,
      officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.PENDING,
    };
  }

  const formattedRto = rtoCode.padStart(2, '0');
  const formattedParts = [stateCode, rtoCode, series || null, numberPart].filter(Boolean);

  return {
    valid: true,
    normalizedPlate,
    formattedPlate: formattedParts.join(' '),
    registrationFormat: 'STANDARD',
    stateCode,
    stateName: stateInfo.name,
    rtoCode: formattedRto,
    series: series || '',
    numberPart,
    datasetVersion: VEHICLE_VALIDATION_DATASET_VERSION,
    validationLevel: VALIDATION_LEVELS.STRUCTURAL_VALIDATED,
    officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.PENDING,
    statusMessage: 'Registration format validated — official vehicle verification pending.',
  };
};

/**
 * Optional Level-3 external verification adapter hook.
 * Only calls an authorized licensed vehicle verification gateway if configured via env.
 * Never claims government verification when external provider is absent or fails.
 */
export const verifyWithOfficialVehicleProvider = async ({ normalizedPlate }) => {
  const providerUrl = process.env.VEHICLE_VERIFICATION_API_URL;
  const providerKey = process.env.VEHICLE_VERIFICATION_API_KEY;

  if (!providerUrl || !providerKey) {
    return {
      attempted: false,
      verified: false,
      validationLevel: VALIDATION_LEVELS.STRUCTURAL_VALIDATED,
      officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.PENDING,
      provider: null,
      externalRef: null,
      message: 'Registration format validated — official vehicle verification pending.',
    };
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(providerUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${providerKey}`,
      },
      body: JSON.stringify({ registrationNumber: normalizedPlate }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!resp.ok) {
      return {
        attempted: true,
        verified: false,
        validationLevel: VALIDATION_LEVELS.STRUCTURAL_VALIDATED,
        officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.UNAVAILABLE,
        provider: 'licensed_vahan_gateway',
        externalRef: null,
        message: 'Registration format validated — official vehicle verification unavailable right now.',
      };
    }

    const body = await resp.json();
    if (body?.verified === true) {
      return {
        attempted: true,
        verified: true,
        validationLevel: VALIDATION_LEVELS.OFFICIAL_VERIFIED,
        officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.VERIFIED,
        provider: 'licensed_vahan_gateway',
        externalRef: body.referenceId || null,
        message: 'Vehicle registration verified via licensed provider.',
      };
    }

    return {
      attempted: true,
      verified: false,
      validationLevel: VALIDATION_LEVELS.STRUCTURAL_VALIDATED,
      officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.FAILED,
      provider: 'licensed_vahan_gateway',
      externalRef: body?.referenceId || null,
      message: body?.message || 'Official vehicle record could not be confirmed.',
    };
  } catch {
    return {
      attempted: true,
      verified: false,
      validationLevel: VALIDATION_LEVELS.STRUCTURAL_VALIDATED,
      officialVerificationStatus: OFFICIAL_VERIFICATION_STATUS.UNAVAILABLE,
      provider: 'licensed_vahan_gateway',
      externalRef: null,
      message: 'Registration format validated — official vehicle verification unavailable right now.',
    };
  }
};

export const assertValidIndianPlateOrThrow = (rawInput) => {
  const result = validateIndianVehicleRegistration(rawInput);
  if (!result.valid) {
    throw new AppError(400, result.message, result.code, {
      normalizedPlate: result.normalizedPlate,
      validationLevel: result.validationLevel,
    });
  }
  return result;
};
