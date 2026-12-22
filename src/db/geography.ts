import { customType } from 'drizzle-orm/pg-core';
import type { Point } from '../lib/geo.ts';

// PostGIS writes longitude first. This file is the only place that knows.
const pair = (p: Point) => `${p.longitude} ${p.latitude}`;

export const geographyPoint = customType<{ data: Point; driverData: string }>({
  dataType: () => 'geography(Point, 4326)',
  toDriver: (point) => `SRID=4326;POINT(${pair(point)})`,
  fromDriver: (hex) => readGeometry(hex)[0]!,
});

export const geographyLine = customType<{ data: Point[]; driverData: string }>({
  dataType: () => 'geography(LineString, 4326)',
  toDriver: (line) => `SRID=4326;LINESTRING(${line.map(pair).join(',')})`,
  fromDriver: (hex) => readGeometry(hex),
});

/** Reads the binary form PostGIS returns for a 2D point or line. */
export function readGeometry(hex: string): Point[] {
  const data = Buffer.from(hex, 'hex');
  const little = data[0] === 1;
  const uint = (at: number) => (little ? data.readUInt32LE(at) : data.readUInt32BE(at));
  const double = (at: number) => (little ? data.readDoubleLE(at) : data.readDoubleBE(at));
  const type = uint(1);
  let at = type & 0x20000000 ? 9 : 5; // an SRID may follow the type
  const isPoint = (type & 0xff) === 1;
  const count = isPoint ? 1 : uint(at);
  if (!isPoint) at += 4;
  return Array.from({ length: count }, (_, i) => ({
    longitude: double(at + i * 16),
    latitude: double(at + i * 16 + 8),
  }));
}
