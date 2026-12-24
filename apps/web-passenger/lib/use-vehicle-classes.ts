'use client';

import { useEffect, useState } from 'react';
import { api } from './api';
import { VEHICLE_CLASSES } from './vehicles';

/** The website's vehicle classes with the current "from" prices. */
export function useVehicleClasses() {
  const [classes, setClasses] = useState(VEHICLE_CLASSES);

  useEffect(() => {
    let active = true;
    api<Array<{ id: string; fromPrice: string }>>('/marketplace/vehicle-categories')
      .then((rows) => {
        if (!active) return;
        const prices = new Map(rows.map((r) => [r.id, r.fromPrice]));
        setClasses(
          VEHICLE_CLASSES.map((vc) => ({ ...vc, fromPrice: prices.get(vc.id) ?? vc.fromPrice })),
        );
      })
      .catch(() => {
        // Keep the built-in prices when the server cannot be reached.
      });
    return () => {
      active = false;
    };
  }, []);

  return classes;
}
