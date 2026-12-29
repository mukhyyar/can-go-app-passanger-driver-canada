'use client';

import { useEffect, useState } from 'react';
import { api } from './api';
import { FALLBACK_VEHICLE_CLASSES, type VehicleClass } from './vehicles';

let lastLoaded: VehicleClass[] | null = null;
let inflight: Promise<VehicleClass[]> | null = null;

function fetchVehicleClasses(): Promise<VehicleClass[]> {
  inflight ??= api<VehicleClass[]>('/marketplace/vehicle-categories')
    .then((rows) => {
      if (rows.length) lastLoaded = rows;
      return lastLoaded ?? FALLBACK_VEHICLE_CLASSES;
    })
    .catch(() => lastLoaded ?? FALLBACK_VEHICLE_CLASSES)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/**
 * The vehicle categories set in the admin portal, the same list the mobile app
 * shows. Reloads when the visitor comes back to the tab. While `loading`, the
 * classes only hold the space and must not be shown.
 */
export function useVehicleClasses() {
  const [classes, setClasses] = useState<VehicleClass[] | null>(null);

  useEffect(() => {
    let active = true;
    const load = () => {
      void fetchVehicleClasses().then((rows) => {
        if (active) setClasses(rows);
      });
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') load();
    };
    load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return { classes: classes ?? FALLBACK_VEHICLE_CLASSES, loading: classes === null };
}
