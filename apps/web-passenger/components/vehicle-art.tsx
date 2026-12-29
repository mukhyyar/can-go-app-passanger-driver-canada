import { vehicleClassImage, type VehicleClass } from '../lib/vehicles';

export function VehiclePhoto({ vehicle }: { vehicle: VehicleClass }) {
  return (
    <img
      className="car"
      src={vehicleClassImage(vehicle)}
      alt={`${vehicle.name} class`}
      width={160}
      height={90}
    />
  );
}
