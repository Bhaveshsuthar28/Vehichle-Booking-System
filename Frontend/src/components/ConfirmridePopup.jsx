import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, MapPinCheck, Navigation, ShieldCheck } from 'lucide-react';
import { Button, Input, useToast } from './common/index.js';
import { RideRequestCard } from './ride/RideRequestCard.jsx';
import {
  CAPTAIN_ACTIVE_RIDE_KEY,
  getApiErrorMessage,
  rideService,
} from '../services/api.js';

export const ConfirmRidePopup = ({
  ride,
  distanceKm = null,
  onClose,
  onRideUpdated,
  onRideReleased,
}) => {
  const [otp, setOtp] = useState('');
  const [error, setError] = useState('');
  const [isStarting, setIsStarting] = useState(false);
  const [isMarkingArrived, setIsMarkingArrived] = useState(false);
  const [isReleasing, setIsReleasing] = useState(false);

  const navigate = useNavigate();
  const toast = useToast();

  if (!ride) return null;

  const isOtpValid = otp.length === 4;

  const handleReleaseRide = async () => {
    if (isReleasing || isStarting || !ride?._id) return;
    setError('');
    setIsReleasing(true);
    try {
      await rideService.releaseRide(ride._id, 'Captain cancelled before pickup');
      sessionStorage.removeItem(CAPTAIN_ACTIVE_RIDE_KEY);
      toast.info('Ride released back to nearby online drivers.');
      onRideReleased?.();
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Unable to release ride right now.');
      setError(msg);
      toast.error(msg);
    } finally {
      setIsReleasing(false);
    }
  };

  const handleMarkArrived = async () => {
    if (isMarkingArrived || !ride?._id) return;
    setIsMarkingArrived(true);
    try {
      const res = await rideService.markArrived(ride._id);
      if (res.data) {
        onRideUpdated?.(res.data);
      }
      toast.success('Passenger notified that you have arrived at pickup.');
    } catch (err) {
      toast.error(getApiErrorMessage(err, 'Could not mark arrival right now.'));
    } finally {
      setIsMarkingArrived(false);
    }
  };

  const SubmitHandler = async (e) => {
    e.preventDefault();
    if (isStarting || !ride?._id || !isOtpValid) return;

    setError('');
    setIsStarting(true);

    try {
      const response = await rideService.startRide(ride._id, otp);
      if (response.status === 200) {
        const ridePayload = response.data;
        sessionStorage.setItem(CAPTAIN_ACTIVE_RIDE_KEY, JSON.stringify(ridePayload));
        toast.success('OTP verified! Ride started.');
        onClose?.();
        navigate('/captain-riding', { state: { ride: ridePayload }, replace: true });
      }
    } catch (err) {
      const msg = getApiErrorMessage(err, 'Invalid OTP or unable to start ride.');
      setError(msg);
      toast.error(msg);
    } finally {
      setIsStarting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#FFC928] text-[#17243A]">
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h3 className="text-lg font-extrabold text-[#17243A]">
              Head to Pickup & Enter OTP
            </h3>
            <p className="text-xs text-[#687386]">
              Navigate to pickup, then ask passenger for their 4-digit PIN.
            </p>
          </div>
        </div>
      </div>

      <RideRequestCard ride={ride} distanceKm={distanceKm} />

      <a
        href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
          ride.pickup || ''
        )}`}
        target="_blank"
        rel="noreferrer"
        className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-[#E2E6ED] bg-[#F5F6F8] px-4 py-2.5 text-sm font-bold text-[#17243A] hover:bg-[#E2E6ED] transition"
      >
        <Navigation className="h-4 w-4 text-[#16A36A]" aria-hidden="true" />
        <span>Navigate to Pickup</span>
      </a>

      {ride.arrivedAt ? (
        <div className="flex items-center justify-center gap-2 rounded-xl border border-[#16A36A]/30 bg-[#16A36A]/10 px-3 py-2 text-xs font-bold text-[#16A36A]">
          <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
          <span>Arrived at pickup — ask passenger for 4-digit OTP</span>
        </div>
      ) : (
        <Button
          type="button"
          variant="primary"
          fullWidth
          loading={isMarkingArrived}
          onClick={handleMarkArrived}
          leftIcon={<MapPinCheck className="h-4 w-4" />}
        >
          I&apos;ve Arrived at Pickup
        </Button>
      )}

      <form onSubmit={SubmitHandler} className="space-y-3">
        <Input
          label="4-digit Ride OTP"
          type="text"
          maxLength={4}
          inputMode="numeric"
          pattern="[0-9]*"
          required
          placeholder="0000"
          className="text-center text-xl font-extrabold tracking-[0.45em]"
          value={otp}
          error={error}
          onChange={(e) => {
            setOtp(e.target.value.replace(/[^0-9]/g, '').slice(0, 4));
            if (error) setError('');
          }}
        />

        <div className="flex gap-3 pt-1">
          <Button
            type="button"
            variant="outline"
            fullWidth
            disabled={isStarting || isReleasing}
            onClick={onClose}
          >
            Back
          </Button>
          <Button
            type="submit"
            variant="success"
            fullWidth
            disabled={!isOtpValid || isReleasing}
            loading={isStarting}
          >
            {isStarting ? 'Starting...' : 'Start Ride'}
          </Button>
        </div>

        <Button
          type="button"
          variant="danger"
          fullWidth
          disabled={isStarting}
          loading={isReleasing}
          onClick={handleReleaseRide}
        >
          {isReleasing ? 'Reassigning...' : 'Cancel Ride & Pass to Another Driver'}
        </Button>
      </form>
    </div>
  );
};
