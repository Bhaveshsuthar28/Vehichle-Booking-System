import { RideRequestCard } from './ride/RideRequestCard.jsx';

export const UserInfoForDriver = ({ ride, distanceKm = null }) => {
  return <RideRequestCard ride={ride} distanceKm={distanceKm} />;
};
