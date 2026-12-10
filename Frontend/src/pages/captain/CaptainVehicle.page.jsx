import { useContext, useEffect, useState } from 'react';
import { Car, CheckCircle2, FileCheck2, History, ShieldAlert, Upload } from 'lucide-react';
import { CaptainLayout } from '../../components/layout/CaptainLayout.jsx';
import {
  AwaitingBackendBanner,
  Button,
  Card,
  Input,
  Loader,
  useToast,
} from '../../components/common/index.js';
import { VehicleIcon } from '../../components/ride/VehicleCard.jsx';
import { CaptainDataContext } from '../../context/UserDataContext.jsx';
import { getApiErrorMessage, vehicleService } from '../../services/api.js';
import {
  normalizeVehicleRegistration,
  validateIndianVehicleRegistration,
} from '../../utils/indiaVehicleValidation.js';

const REQUIRED_DOCS = [
  { id: 'license', label: 'Driving License' },
  { id: 'rc', label: 'Vehicle Registration (RC)' },
  { id: 'insurance', label: 'Motor Insurance Policy' },
];

export const CaptainVehicle = () => {
  const { captain, setCaptain, isloading } = useContext(CaptainDataContext);
  const [selectedFiles, setSelectedFiles] = useState({});
  const [uploadNotice, setUploadNotice] = useState('');
  const [verificationInfo, setVerificationInfo] = useState(null);
  const [isEditingPlate, setIsEditingPlate] = useState(false);
  const [newPlate, setNewPlate] = useState('');
  const [correctionReason, setCorrectionReason] = useState('');
  const [plateError, setPlateError] = useState('');
  const [savingPlate, setSavingPlate] = useState(false);
  const toast = useToast();

  const vehicle = verificationInfo?.vehicle || captain?.vehicle;

  useEffect(() => {
    let active = true;
    vehicleService
      .getVerificationStatus()
      .then((res) => {
        if (active && res.data) {
          setVerificationInfo(res.data);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleFileChange = (docId, file) => {
    if (!file) return;
    setSelectedFiles((prev) => ({
      ...prev,
      [docId]: {
        name: file.name,
        sizeKb: Math.max(1, Math.round(file.size / 1024)),
      },
    }));
    setUploadNotice('');
  };

  const handleAttemptUpload = () => {
    const msg =
      'Document upload cannot be completed: POST /api/captains/documents is not implemented on the backend.';
    setUploadNotice(msg);
    toast.warning('Document upload API is awaiting backend integration.');
  };

  const handleSavePlate = async (e) => {
    e.preventDefault();
    const check = validateIndianVehicleRegistration(newPlate);
    if (!check.valid) {
      setPlateError(check.message);
      return;
    }
    setPlateError('');
    setSavingPlate(true);
    try {
      const res = await vehicleService.registerOrUpdateVehicle({
        registrationNumber: check.normalizedPlate,
        reason: correctionReason.trim() || 'Captain vehicle plate typo correction',
      });
      setVerificationInfo(res.data);
      if (res.data?.vehicle && captain) {
        setCaptain((prev) => ({
          ...prev,
          vehicle: res.data.vehicle,
        }));
      }
      setIsEditingPlate(false);
      setNewPlate('');
      setCorrectionReason('');
      toast.success('Vehicle registration updated & validated.');
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Could not update vehicle registration.');
      setPlateError(msg);
      toast.error(msg);
    } finally {
      setSavingPlate(false);
    }
  };

  const officialStatusLabel =
    vehicle?.officialVerificationStatus === 'OFFICIAL_VERIFIED'
      ? 'Official Registry Verified'
      : 'Registration format validated — official vehicle verification pending.';

  return (
    <CaptainLayout
      title="Vehicle, Documents & Status"
      subtitle="Registered vehicle details, onboarding status, and compliance documents."
    >
      {isloading && !captain ? (
        <Loader label="Loading vehicle details..." />
      ) : (
        <div className="space-y-4">
          <Card padding="p-5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3.5">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FFC928] text-[#17243A]">
                  <VehicleIcon type={vehicle?.vehicleType} className="h-6 w-6" />
                </div>
                <div>
                  <h2 className="text-lg font-extrabold capitalize text-[#17243A]">
                    {vehicle?.vehicleType || 'Registered Vehicle'}
                  </h2>
                  <p className="text-xs text-[#687386]">
                    Plate:{' '}
                    <span className="font-bold text-[#17243A]">
                      {vehicle?.plate || '--'}
                    </span>
                  </p>
                </div>
              </div>

              <span className="rounded-full border border-[#E7A522]/40 bg-[#FFC928]/20 px-3 py-1 text-xs font-bold capitalize text-[#17243A]">
                {captain?.status || 'inactive'}
              </span>
            </div>

            <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-[#F5F6F8] pt-4 text-sm">
              <div className="rounded-xl bg-[#F5F6F8] p-3">
                <dt className="text-xs font-semibold text-[#687386]">Color</dt>
                <dd className="mt-0.5 font-bold capitalize text-[#17243A]">
                  {vehicle?.color || '--'}
                </dd>
              </div>
              <div className="rounded-xl bg-[#F5F6F8] p-3">
                <dt className="text-xs font-semibold text-[#687386]">
                  Passenger Capacity
                </dt>
                <dd className="mt-0.5 font-bold text-[#17243A]">
                  {vehicle?.capacity ? `${vehicle.capacity} seats` : '--'}
                </dd>
              </div>
              <div className="rounded-xl bg-[#F5F6F8] p-3">
                <dt className="text-xs font-semibold text-[#687386]">
                  Application Status
                </dt>
                <dd className="mt-0.5 font-bold text-[#17243A]">
                  Registered ({captain?.status || 'inactive'})
                </dd>
              </div>
              <div className="rounded-xl bg-[#F5F6F8] p-3">
                <dt className="text-xs font-semibold text-[#687386]">
                  Vehicle Category
                </dt>
                <dd className="mt-0.5 flex items-center gap-1.5 font-bold capitalize text-[#17243A]">
                  <Car className="h-3.5 w-3.5" aria-hidden="true" />
                  {vehicle?.vehicleType || '--'}
                </dd>
              </div>
            </dl>

            <div className="mt-4 rounded-xl border border-[#E2E6ED] bg-[#F5F6F8] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CheckCircle2
                    className={`h-4 w-4 ${
                      vehicle?.officialVerificationStatus === 'OFFICIAL_VERIFIED'
                        ? 'text-[#16A36A]'
                        : 'text-[#E7A522]'
                    }`}
                  />
                  <span className="text-xs font-bold text-[#17243A]">
                    {vehicle?.validationLevel || 'STRUCTURAL_VALIDATED'}
                    {vehicle?.stateCode ? ` • ${vehicle.stateCode}` : ''}
                    {vehicle?.registrationFormat === 'BH_SERIES' ? ' (Bharat Series)' : ''}
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setNewPlate(vehicle?.normalizedPlate || vehicle?.plate || '');
                    setPlateError('');
                    setIsEditingPlate((prev) => !prev);
                  }}
                >
                  {isEditingPlate ? 'Cancel Edit' : 'Correct Plate'}
                </Button>
              </div>
              <p className="mt-1 text-xs text-[#687386]">{officialStatusLabel}</p>

              {isEditingPlate && (
                <form onSubmit={handleSavePlate} className="mt-3 space-y-3 border-t border-[#E2E6ED] pt-3">
                  <Input
                    label="Vehicle Registration Number"
                    placeholder="GJ01AB1234"
                    value={newPlate}
                    error={plateError}
                    onChange={(e) => {
                      setNewPlate(e.target.value.toUpperCase().replace(/[^A-Z0-9\s-]/g, ''));
                      if (plateError) setPlateError('');
                    }}
                  />
                  <Input
                    label="Reason for correction"
                    placeholder="Typo in series characters"
                    value={correctionReason}
                    onChange={(e) => setCorrectionReason(e.target.value)}
                  />
                  <Button type="submit" loading={savingPlate} fullWidth>
                    Save Normalized Plate ({normalizeVehicleRegistration(newPlate) || '--'})
                  </Button>
                </form>
              )}
            </div>

            {Array.isArray(verificationInfo?.auditHistory) &&
              verificationInfo.auditHistory.length > 0 && (
                <div className="mt-4 border-t border-[#F5F6F8] pt-3">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-bold text-[#17243A]">
                    <History className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Registration Verification Audit Trail</span>
                  </div>
                  <div className="space-y-1.5">
                    {verificationInfo.auditHistory.slice(0, 5).map((entry, idx) => (
                      <div
                        key={entry.id || entry._id || idx}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#F5F6F8] px-3 py-2 text-xs"
                      >
                        <span className="font-semibold text-[#17243A]">
                          {entry.previous_plate || entry.previousPlate
                            ? `${entry.previous_plate || entry.previousPlate} → `
                            : ''}
                          {entry.new_plate || entry.newPlate}
                        </span>
                        <span className="text-[#687386]">
                          {entry.validation_level || entry.validationLevel}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
          </Card>

          <AwaitingBackendBanner
            feature="Document Upload & Verification"
            endpointHint="POST /api/captains/documents & GET /api/captains/application-status"
          />

          <Card padding="p-4" className="space-y-3">
            <div className="flex items-center gap-2">
              <FileCheck2 className="h-5 w-5 text-[#17243A]" aria-hidden="true" />
              <h3 className="text-sm font-extrabold text-[#17243A]">
                Required Compliance Documents
              </h3>
            </div>

            {REQUIRED_DOCS.map((doc) => {
              const fileMeta = selectedFiles[doc.id];
              return (
                <div
                  key={doc.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl border border-[#E2E6ED] bg-[#F5F6F8] p-3"
                >
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-[#17243A]">{doc.label}</p>
                    <p className="truncate text-xs text-[#687386]">
                      {fileMeta
                        ? `Selected locally: ${fileMeta.name} (${fileMeta.sizeKb} KB)`
                        : 'Not uploaded (awaiting backend endpoint)'}
                    </p>
                  </div>

                  <label className="inline-flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[#E2E6ED] bg-white px-3 py-1.5 text-xs font-bold text-[#17243A] hover:bg-[#FFC928]/20 transition shrink-0">
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{fileMeta ? 'Change File' : 'Select File'}</span>
                    <input
                      type="file"
                      accept="image/*,.pdf"
                      className="sr-only"
                      onChange={(e) => handleFileChange(doc.id, e.target.files?.[0])}
                    />
                  </label>
                </div>
              );
            })}

            {uploadNotice && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-[#DC4545]/30 bg-[#DC4545]/10 p-3 text-xs font-medium text-[#DC4545]"
              >
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{uploadNotice}</span>
              </div>
            )}

            <Button
              fullWidth
              variant="outline"
              disabled={Object.keys(selectedFiles).length === 0}
              onClick={handleAttemptUpload}
            >
              Submit Documents (Awaiting Backend)
            </Button>
          </Card>
        </div>
      )}
    </CaptainLayout>
  );
};
