export const INDIA_STATE_UT_REGISTRY = {
  AN: 'Andaman and Nicobar Islands',
  AP: 'Andhra Pradesh',
  AR: 'Arunachal Pradesh',
  AS: 'Assam',
  BR: 'Bihar',
  CG: 'Chhattisgarh',
  CH: 'Chandigarh',
  DD: 'Dadra and Nagar Haveli and Daman and Diu',
  DL: 'Delhi',
  DN: 'Dadra and Nagar Haveli (Legacy)',
  GA: 'Goa',
  GJ: 'Gujarat',
  HP: 'Himachal Pradesh',
  HR: 'Haryana',
  JH: 'Jharkhand',
  JK: 'Jammu and Kashmir',
  KA: 'Karnataka',
  KL: 'Kerala',
  LA: 'Ladakh',
  LD: 'Lakshadweep',
  MH: 'Maharashtra',
  ML: 'Meghalaya',
  MN: 'Manipur',
  MP: 'Madhya Pradesh',
  MZ: 'Mizoram',
  NL: 'Nagaland',
  OD: 'Odisha',
  OR: 'Odisha (Legacy)',
  PB: 'Punjab',
  PY: 'Puducherry',
  RJ: 'Rajasthan',
  SK: 'Sikkim',
  TN: 'Tamil Nadu',
  TR: 'Tripura',
  TS: 'Telangana',
  TG: 'Telangana (TG Series)',
  UA: 'Uttarakhand (Legacy)',
  UK: 'Uttarakhand',
  UP: 'Uttar Pradesh',
  WB: 'West Bengal',
};

export const VEHICLE_CAPACITY_MAP = {
  bike: 1,
  auto: 3,
  car: 4,
};

const BH_SERIES_REGEX = /^(\d{2})BH(\d{4})([A-Z]{1,2})$/;
const STANDARD_INDIA_REGEX = /^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/;

export const normalizeVehicleRegistration = (value = '') =>
  String(value).trim().toUpperCase().replace(/[\s-]+/g, '');

export const validateIndianVehicleRegistration = (rawInput = '') => {
  if (!String(rawInput).trim()) {
    return {
      valid: false,
      code: 'MISSING_REGISTRATION',
      message: 'Vehicle registration number is required.',
      normalizedPlate: '',
    };
  }

  const trimmedUpper = String(rawInput).trim().toUpperCase();
  if (/[^A-Z0-9\s-]/.test(trimmedUpper)) {
    return {
      valid: false,
      code: 'INVALID_CHARACTERS',
      message: 'Only letters, numbers, spaces, and hyphens are permitted.',
      normalizedPlate: normalizeVehicleRegistration(trimmedUpper),
    };
  }

  const normalizedPlate = normalizeVehicleRegistration(trimmedUpper);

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
        message: `BH-series year (${yyStr}) must be between 21 and ${maxYear2Digit}.`,
        normalizedPlate,
        registrationFormat: 'BH_SERIES',
      };
    }

    if (num < 1 || num > 9999) {
      return {
        valid: false,
        code: 'INVALID_REGISTRATION_NUMBER',
        message: 'BH-series number must be between 0001 and 9999.',
        normalizedPlate,
        registrationFormat: 'BH_SERIES',
      };
    }

    if (/[IO]/.test(seriesStr)) {
      return {
        valid: false,
        code: 'INVALID_BH_SERIES_LETTERS',
        message: 'BH-series suffix cannot include letters I or O per MoRTH rules.',
        normalizedPlate,
        registrationFormat: 'BH_SERIES',
      };
    }

    return {
      valid: true,
      normalizedPlate,
      formattedPlate: `${yyStr} BH ${numStr} ${seriesStr}`,
      registrationFormat: 'BH_SERIES',
      stateCode: 'BH',
      stateName: 'Bharat Series (All-India)',
      validationLevel: 'STRUCTURAL_VALIDATED',
      officialVerificationStatus: 'OFFICIAL_VERIFICATION_PENDING',
      statusMessage: 'Registration format validated — official vehicle verification pending.',
    };
  }

  if (/^\d+BH/.test(normalizedPlate)) {
    return {
      valid: false,
      code: 'MALFORMED_BH_SERIES',
      message: 'Expected Bharat Series format: YY BH #### XX (e.g., 22BH1234AA).',
      normalizedPlate,
      registrationFormat: 'BH_SERIES',
    };
  }

  const stdMatch = normalizedPlate.match(STANDARD_INDIA_REGEX);
  if (!stdMatch) {
    return {
      valid: false,
      code: 'INVALID_REGISTRATION_FORMAT',
      message: 'Enter a valid Indian registration number (e.g., GJ01AB1234 or 22BH1234AA).',
      normalizedPlate,
    };
  }

  const [, stateCode, rtoCode, series, numberPart] = stdMatch;
  const stateName = INDIA_STATE_UT_REGISTRY[stateCode];
  if (!stateName) {
    return {
      valid: false,
      code: 'INVALID_STATE_CODE',
      message: `Unknown Indian State/UT registration prefix "${stateCode}".`,
      normalizedPlate,
      stateCode,
    };
  }

  const rtoNum = Number(rtoCode);
  if (!Number.isInteger(rtoNum) || rtoNum < 1 || rtoNum > 99) {
    return {
      valid: false,
      code: 'INVALID_RTO_CODE',
      message: `RTO code "${rtoCode}" is invalid for ${stateName}.`,
      normalizedPlate,
      stateCode,
    };
  }

  const vehNum = Number(numberPart);
  if (!Number.isInteger(vehNum) || vehNum < 1 || vehNum > 9999) {
    return {
      valid: false,
      code: 'INVALID_REGISTRATION_NUMBER',
      message: 'Vehicle registration number digits must be between 1 and 9999.',
      normalizedPlate,
      stateCode,
    };
  }

  return {
    valid: true,
    normalizedPlate,
    formattedPlate: [stateCode, rtoCode, series || null, numberPart].filter(Boolean).join(' '),
    registrationFormat: 'STANDARD',
    stateCode,
    stateName,
    validationLevel: 'STRUCTURAL_VALIDATED',
    officialVerificationStatus: 'OFFICIAL_VERIFICATION_PENDING',
    statusMessage: 'Registration format validated — official vehicle verification pending.',
  };
};
