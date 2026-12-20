export type ZoneType =
  | 'downtown'
  | 'ring_road'
  | 'residential_school'
  | 'commercial_parking';

export const ZONE_SPEED_LIMITS_KMH: Record<ZoneType, number> = {
  downtown: 35,
  ring_road: 90,
  residential_school: 30,
  commercial_parking: 30,
};

export interface RoadNode {
  id: string;
  x: number;
  z: number;
  zone: ZoneType;
  isRoundabout?: boolean;
  isIntersection?: boolean;
}

export interface RoadSegment {
  id: string;
  from: string;
  to: string;
  width: number;
  lanes: number;
  speedLimitKmh: number;
  zone: ZoneType;
  isRoundabout?: boolean;
  isParkingAisle?: boolean;
  bidirectional: boolean;
}

export type BuildingKind = 'office' | 'shop' | 'residential' | 'school' | 'mall' | 'tree';

export interface CityBuilding {
  id: string;
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  kind: BuildingKind;
  color: string;
  label?: string;
}

export interface CityCrosswalk {
  id: string;
  x: number;
  z: number;
  width: number;
  length: number;
  angle: number;
  isSchoolZone: boolean;
}

export interface TrafficLightSpec {
  id: string;
  nodeId: string;
  x: number;
  z: number;
  initialPhaseOffset: number;
}

export interface ParkingBay {
  id: string;
  label: string;
  x: number;
  z: number;
  /** Target heading in radians (0 = +X East, PI/2 = +Z North). */
  heading: number;
  width: number;
  length: number;
  occupied: boolean;
  /** Aisle point just in front of the bay for A* routing & Auto-Park approach. */
  approachX: number;
  approachZ: number;
  parkedCarColor?: string;
}

export interface RoundaboutSpec {
  id: string;
  x: number;
  z: number;
  radius: number;
  roadWidth: number;
}

export interface CityPoi {
  id: string;
  name: string;
  x: number;
  z: number;
  zone: ZoneType;
  description: string;
}

export interface CityMap {
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  nodes: RoadNode[];
  nodeById: Record<string, RoadNode>;
  segments: RoadSegment[];
  buildings: CityBuilding[];
  crosswalks: CityCrosswalk[];
  trafficLightPositions: TrafficLightSpec[];
  parkingBays: ParkingBay[];
  roundabouts: RoundaboutSpec[];
  pois: CityPoi[];
}

export interface RouteWaypoint {
  x: number;
  z: number;
  speedLimitKmh: number;
  zone: ZoneType;
}

export interface CityRoute {
  waypoints: RouteWaypoint[];
  totalDistanceM: number;
  etaSeconds: number;
}

/**
 * Signed distance to an axis-aligned rounded rectangle centered at origin.
 * Negative inside, positive outside.
 */
function sdRoundedBox(x: number, z: number, halfW: number, halfH: number, radius: number): number {
  const qx = Math.abs(x) - (halfW - radius);
  const qz = Math.abs(z) - (halfH - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qz), 0) - radius;
}

/**
 * Determine which urban zone contains world point (x, z).
 *
 * Coordinate convention:
 * - x: East (+), West (-) in [-120, 120] meters
 * - z: North (+), South (-) in [-120, 120] meters
 */
export function getZoneAt(x: number, z: number): ZoneType {
  // Outer Rocade Périphérique loop (around r ~ 95m rounded box)
  if (sdRoundedBox(x, z, 82, 82, 22) >= 0) {
    return 'ring_road';
  }
  // Quartier résidentiel Nord + École (z in [45, 80])
  if (z >= 42) {
    return 'residential_school';
  }
  // Quartier résidentiel Sud + Petit Centre Commercial & Parking (z in [-80, -45])
  if (z <= -42) {
    return 'commercial_parking';
  }
  // Centre-ville dense + east/west roundabout connectors
  return 'downtown';
}

export function getSpeedLimitAt(x: number, z: number): number {
  const zone = getZoneAt(x, z);
  // Slow speed limit inside the commercial parking lot
  if (zone === 'commercial_parking' && z <= -56 && z >= -72 && Math.abs(x) <= 28) {
    return 20;
  }
  return ZONE_SPEED_LIMITS_KMH[zone];
}

// ---------------------------------------------------------------------------
// Road Graph Construction
// ---------------------------------------------------------------------------

const NODES: RoadNode[] = [
  // 1. Downtown 3x3 grid ([-28, 28] x [-28, 28])
  { id: 'dt_nw', x: -28, z: 28, zone: 'downtown', isIntersection: true },
  { id: 'dt_n', x: 0, z: 28, zone: 'downtown', isIntersection: true },
  { id: 'dt_ne', x: 28, z: 28, zone: 'downtown', isIntersection: true },
  { id: 'dt_w', x: -28, z: 0, zone: 'downtown', isIntersection: true },
  { id: 'dt_c', x: 0, z: 0, zone: 'downtown', isIntersection: true },
  { id: 'dt_e', x: 28, z: 0, zone: 'downtown', isIntersection: true },
  { id: 'dt_sw', x: -28, z: -28, zone: 'downtown', isIntersection: true },
  { id: 'dt_s', x: 0, z: -28, zone: 'downtown', isIntersection: true },
  { id: 'dt_se', x: 28, z: -28, zone: 'downtown', isIntersection: true },

  // 2. East Roundabout centered at (62, 0), radius 10m
  { id: 'rb_e_w', x: 52, z: 0, zone: 'downtown', isRoundabout: true },
  { id: 'rb_e_s', x: 62, z: -10, zone: 'downtown', isRoundabout: true },
  { id: 'rb_e_e', x: 72, z: 0, zone: 'downtown', isRoundabout: true },
  { id: 'rb_e_n', x: 62, z: 10, zone: 'downtown', isRoundabout: true },

  // 3. West Roundabout centered at (-62, 0), radius 10m
  { id: 'rb_w_e', x: -52, z: 0, zone: 'downtown', isRoundabout: true },
  { id: 'rb_w_n', x: -62, z: 10, zone: 'downtown', isRoundabout: true },
  { id: 'rb_w_w', x: -72, z: 0, zone: 'downtown', isRoundabout: true },
  { id: 'rb_w_s', x: -62, z: -10, zone: 'downtown', isRoundabout: true },

  // 4. Quartier résidentiel Nord + École (z in [54, 72])
  { id: 'res_w', x: -36, z: 54, zone: 'residential_school', isIntersection: true },
  { id: 'res_c', x: 0, z: 54, zone: 'residential_school', isIntersection: true },
  { id: 'res_e', x: 36, z: 54, zone: 'residential_school', isIntersection: true },
  { id: 'res_nw', x: -36, z: 72, zone: 'residential_school' },
  { id: 'res_nc', x: 0, z: 72, zone: 'residential_school', isIntersection: true },
  { id: 'res_ne', x: 36, z: 72, zone: 'residential_school' },

  // 5. Quartier résidentiel Sud + Centre Commercial & Parking (z in [-74, -50])
  { id: 'com_w', x: -36, z: -50, zone: 'commercial_parking', isIntersection: true },
  { id: 'com_c', x: 0, z: -50, zone: 'commercial_parking', isIntersection: true },
  { id: 'com_e', x: 36, z: -50, zone: 'commercial_parking', isIntersection: true },
  { id: 'park_w', x: -24, z: -62, zone: 'commercial_parking' },
  { id: 'park_c', x: 0, z: -62, zone: 'commercial_parking' },
  { id: 'park_e', x: 24, z: -62, zone: 'commercial_parking' },
  { id: 'com_sw', x: -36, z: -74, zone: 'commercial_parking' },
  { id: 'com_s', x: 0, z: -74, zone: 'commercial_parking', isIntersection: true },
  { id: 'com_se', x: 36, z: -74, zone: 'commercial_parking' },

  // 6. Rocade Périphérique (16-node smooth rounded-rect 2-lane loop at ~95m)
  { id: 'rr_e', x: 95, z: 0, zone: 'ring_road' },
  { id: 'rr_ene', x: 95, z: 45, zone: 'ring_road' },
  { id: 'rr_ne', x: 84, z: 80, zone: 'ring_road' },
  { id: 'rr_nne', x: 48, z: 95, zone: 'ring_road' },
  { id: 'rr_n', x: 0, z: 95, zone: 'ring_road' },
  { id: 'rr_nnw', x: -48, z: 95, zone: 'ring_road' },
  { id: 'rr_nw', x: -84, z: 80, zone: 'ring_road' },
  { id: 'rr_wnw', x: -95, z: 45, zone: 'ring_road' },
  { id: 'rr_w', x: -95, z: 0, zone: 'ring_road' },
  { id: 'rr_wsw', x: -95, z: -45, zone: 'ring_road' },
  { id: 'rr_sw', x: -84, z: -80, zone: 'ring_road' },
  { id: 'rr_ssw', x: -48, z: -95, zone: 'ring_road' },
  { id: 'rr_s', x: 0, z: -95, zone: 'ring_road' },
  { id: 'rr_sse', x: 48, z: -95, zone: 'ring_road' },
  { id: 'rr_se', x: 84, z: -80, zone: 'ring_road' },
  { id: 'rr_ese', x: 95, z: -45, zone: 'ring_road' },
];

const NODE_BY_ID: Record<string, RoadNode> = Object.fromEntries(
  NODES.map((node) => [node.id, node]),
);

function seg(
  from: string,
  to: string,
  opts: Partial<Omit<RoadSegment, 'id' | 'from' | 'to'>> = {},
): RoadSegment {
  const fromNode = NODE_BY_ID[from];
  const zone = opts.zone ?? fromNode?.zone ?? 'downtown';
  return {
    id: `${from}__${to}`,
    from,
    to,
    width: opts.width ?? (zone === 'ring_road' ? 12 : zone === 'downtown' ? 9 : 8),
    lanes: opts.lanes ?? 2,
    speedLimitKmh: opts.speedLimitKmh ?? ZONE_SPEED_LIMITS_KMH[zone],
    zone,
    isRoundabout: opts.isRoundabout ?? false,
    isParkingAisle: opts.isParkingAisle ?? false,
    bidirectional: opts.bidirectional ?? true,
  };
}

const SEGMENTS: RoadSegment[] = [
  // Downtown horizontal avenues
  seg('dt_nw', 'dt_n'),
  seg('dt_n', 'dt_ne'),
  seg('dt_w', 'dt_c'),
  seg('dt_c', 'dt_e'),
  seg('dt_sw', 'dt_s'),
  seg('dt_s', 'dt_se'),

  // Downtown vertical streets
  seg('dt_nw', 'dt_w'),
  seg('dt_w', 'dt_sw'),
  seg('dt_n', 'dt_c'),
  seg('dt_c', 'dt_s'),
  seg('dt_ne', 'dt_e'),
  seg('dt_e', 'dt_se'),

  // East Roundabout loop + connectors
  seg('rb_e_w', 'rb_e_s', { isRoundabout: true, speedLimitKmh: 40, width: 8 }),
  seg('rb_e_s', 'rb_e_e', { isRoundabout: true, speedLimitKmh: 40, width: 8 }),
  seg('rb_e_e', 'rb_e_n', { isRoundabout: true, speedLimitKmh: 40, width: 8 }),
  seg('rb_e_n', 'rb_e_w', { isRoundabout: true, speedLimitKmh: 40, width: 8 }),
  seg('dt_e', 'rb_e_w', { speedLimitKmh: 45, width: 9 }),
  seg('rb_e_e', 'rr_e', { speedLimitKmh: 70, width: 10, zone: 'ring_road' }),
  seg('rb_e_n', 'res_e', { speedLimitKmh: 40, width: 8 }),
  seg('rb_e_s', 'com_e', { speedLimitKmh: 40, width: 8 }),

  // West Roundabout loop + connectors
  seg('rb_w_e', 'rb_w_n', { isRoundabout: true, speedLimitKmh: 40, width: 8 }),
  seg('rb_w_n', 'rb_w_w', { isRoundabout: true, speedLimitKmh: 40, width: 8 }),
  seg('rb_w_w', 'rb_w_s', { isRoundabout: true, speedLimitKmh: 40, width: 8 }),
  seg('rb_w_s', 'rb_w_e', { isRoundabout: true, speedLimitKmh: 40, width: 8 }),
  seg('dt_w', 'rb_w_e', { speedLimitKmh: 45, width: 9 }),
  seg('rb_w_w', 'rr_w', { speedLimitKmh: 70, width: 10, zone: 'ring_road' }),
  seg('rb_w_n', 'res_w', { speedLimitKmh: 40, width: 8 }),
  seg('rb_w_s', 'com_w', { speedLimitKmh: 40, width: 8 }),

  // Downtown <-> North Residential & School connectors
  seg('dt_nw', 'res_w', { zone: 'residential_school' }),
  seg('dt_n', 'res_c', { zone: 'residential_school' }),
  seg('dt_ne', 'res_e', { zone: 'residential_school' }),

  // North Residential & School grid
  seg('res_w', 'res_c', { zone: 'residential_school', speedLimitKmh: 30 }),
  seg('res_c', 'res_e', { zone: 'residential_school', speedLimitKmh: 30 }),
  seg('res_w', 'res_nw', { zone: 'residential_school', speedLimitKmh: 30 }),
  seg('res_c', 'res_nc', { zone: 'residential_school', speedLimitKmh: 30 }),
  seg('res_e', 'res_ne', { zone: 'residential_school', speedLimitKmh: 30 }),
  seg('res_nw', 'res_nc', { zone: 'residential_school', speedLimitKmh: 30 }),
  seg('res_nc', 'res_ne', { zone: 'residential_school', speedLimitKmh: 30 }),
  seg('res_nc', 'rr_n', { zone: 'ring_road', speedLimitKmh: 65, width: 9 }),

  // Downtown <-> South Commercial & Parking connectors
  seg('dt_sw', 'com_w', { zone: 'commercial_parking' }),
  seg('dt_s', 'com_c', { zone: 'commercial_parking' }),
  seg('dt_se', 'com_e', { zone: 'commercial_parking' }),

  // South Commercial & Parking streets + parking aisle
  seg('com_w', 'com_c', { zone: 'commercial_parking', speedLimitKmh: 30 }),
  seg('com_c', 'com_e', { zone: 'commercial_parking', speedLimitKmh: 30 }),
  seg('com_c', 'park_c', { zone: 'commercial_parking', speedLimitKmh: 20, isParkingAisle: true, width: 7 }),
  seg('park_w', 'park_c', { zone: 'commercial_parking', speedLimitKmh: 20, isParkingAisle: true, width: 7 }),
  seg('park_c', 'park_e', { zone: 'commercial_parking', speedLimitKmh: 20, isParkingAisle: true, width: 7 }),
  seg('com_w', 'park_w', { zone: 'commercial_parking', speedLimitKmh: 20, isParkingAisle: true, width: 7 }),
  seg('com_e', 'park_e', { zone: 'commercial_parking', speedLimitKmh: 20, isParkingAisle: true, width: 7 }),
  seg('com_w', 'com_sw', { zone: 'commercial_parking', speedLimitKmh: 30 }),
  seg('com_e', 'com_se', { zone: 'commercial_parking', speedLimitKmh: 30 }),
  seg('com_sw', 'com_s', { zone: 'commercial_parking', speedLimitKmh: 30 }),
  seg('com_s', 'com_se', { zone: 'commercial_parking', speedLimitKmh: 30 }),
  seg('com_s', 'rr_s', { zone: 'ring_road', speedLimitKmh: 65, width: 9 }),

  // Rocade Périphérique 16-segment loop (90 km/h, 2-lane express)
  seg('rr_e', 'rr_ene', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_ene', 'rr_ne', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_ne', 'rr_nne', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_nne', 'rr_n', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_n', 'rr_nnw', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_nnw', 'rr_nw', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_nw', 'rr_wnw', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_wnw', 'rr_w', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_w', 'rr_wsw', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_wsw', 'rr_sw', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_sw', 'rr_ssw', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_ssw', 'rr_s', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_s', 'rr_sse', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_sse', 'rr_se', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_se', 'rr_ese', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
  seg('rr_ese', 'rr_e', { zone: 'ring_road', speedLimitKmh: 90, width: 12 }),
];

const ROUNDABOUTS: RoundaboutSpec[] = [
  { id: 'rb_east', x: 62, z: 0, radius: 10, roadWidth: 8 },
  { id: 'rb_west', x: -62, z: 0, radius: 10, roadWidth: 8 },
];

// 4 downtown traffic-light intersections
const TRAFFIC_LIGHT_POSITIONS: TrafficLightSpec[] = [
  { id: 'tl_center', nodeId: 'dt_c', x: 0, z: 0, initialPhaseOffset: 0 },
  { id: 'tl_west', nodeId: 'dt_w', x: -28, z: 0, initialPhaseOffset: 8 },
  { id: 'tl_east', nodeId: 'dt_e', x: 28, z: 0, initialPhaseOffset: 14 },
  { id: 'tl_north', nodeId: 'dt_n', x: 0, z: 28, initialPhaseOffset: 4 },
];

// 8 marked parking bays along the commercial parking aisle (z = -62 -> bay center z = -68)
// 3 occupied by parked cars, 5 selectable free bays (P1..P5) for XPeng APA Auto-Park
const PARKING_BAYS: ParkingBay[] = [
  {
    id: 'bay_occ_1',
    label: 'OCC-1',
    x: -21,
    z: -68,
    heading: Math.PI / 2,
    width: 3.2,
    length: 5.4,
    occupied: true,
    approachX: -21,
    approachZ: -62,
    parkedCarColor: '#475569',
  },
  {
    id: 'P1',
    label: 'P1',
    x: -15,
    z: -68,
    heading: Math.PI / 2,
    width: 3.2,
    length: 5.4,
    occupied: false,
    approachX: -15,
    approachZ: -62,
  },
  {
    id: 'P2',
    label: 'P2',
    x: -9,
    z: -68,
    heading: Math.PI / 2,
    width: 3.2,
    length: 5.4,
    occupied: false,
    approachX: -9,
    approachZ: -62,
  },
  {
    id: 'bay_occ_2',
    label: 'OCC-2',
    x: -3,
    z: -68,
    heading: Math.PI / 2,
    width: 3.2,
    length: 5.4,
    occupied: true,
    approachX: -3,
    approachZ: -62,
    parkedCarColor: '#334155',
  },
  {
    id: 'P3',
    label: 'P3',
    x: 3,
    z: -68,
    heading: Math.PI / 2,
    width: 3.2,
    length: 5.4,
    occupied: false,
    approachX: 3,
    approachZ: -62,
  },
  {
    id: 'P4',
    label: 'P4',
    x: 9,
    z: -68,
    heading: Math.PI / 2,
    width: 3.2,
    length: 5.4,
    occupied: false,
    approachX: 9,
    approachZ: -62,
  },
  {
    id: 'bay_occ_3',
    label: 'OCC-3',
    x: 15,
    z: -68,
    heading: Math.PI / 2,
    width: 3.2,
    length: 5.4,
    occupied: true,
    approachX: 15,
    approachZ: -62,
    parkedCarColor: '#1e293b',
  },
  {
    id: 'P5',
    label: 'P5',
    x: 21,
    z: -68,
    heading: Math.PI / 2,
    width: 3.2,
    length: 5.4,
    occupied: false,
    approachX: 21,
    approachZ: -62,
  },
];

// Crosswalks (downtown + yellow school-zone crosswalks)
const CROSSWALKS: CityCrosswalk[] = [
  // Downtown central intersection
  { id: 'cw_dt_c_n', x: 0, z: 7, width: 8.5, length: 3.0, angle: 0, isSchoolZone: false },
  { id: 'cw_dt_c_s', x: 0, z: -7, width: 8.5, length: 3.0, angle: 0, isSchoolZone: false },
  { id: 'cw_dt_c_e', x: 7, z: 0, width: 8.5, length: 3.0, angle: Math.PI / 2, isSchoolZone: false },
  { id: 'cw_dt_c_w', x: -7, z: 0, width: 8.5, length: 3.0, angle: Math.PI / 2, isSchoolZone: false },
  // Downtown west & east
  { id: 'cw_dt_w_e', x: -21, z: 0, width: 8.5, length: 3.0, angle: Math.PI / 2, isSchoolZone: false },
  { id: 'cw_dt_e_w', x: 21, z: 0, width: 8.5, length: 3.0, angle: Math.PI / 2, isSchoolZone: false },
  // School zone yellow crosswalks (École Nord)
  { id: 'cw_school_1', x: -16, z: 54, width: 7.5, length: 3.4, angle: Math.PI / 2, isSchoolZone: true },
  { id: 'cw_school_2', x: -6, z: 54, width: 7.5, length: 3.4, angle: Math.PI / 2, isSchoolZone: true },
  { id: 'cw_school_3', x: 0, z: 62, width: 7.5, length: 3.4, angle: 0, isSchoolZone: true },
  // Shopping center crosswalk
  { id: 'cw_mall_1', x: 0, z: -55, width: 7.0, length: 3.0, angle: 0, isSchoolZone: false },
];

// Buildings, storefronts, school, mall, residential houses, and urban trees
const BUILDINGS: CityBuilding[] = [
  // Downtown quadrant NW (-14, 14)
  { id: 'b_dt_nw_1', x: -17, z: 17, w: 9, d: 9, h: 20, kind: 'office', color: '#334155' },
  { id: 'b_dt_nw_2', x: -9, z: 11, w: 7, d: 8, h: 13, kind: 'shop', color: '#3b82f6' },
  // Downtown quadrant NE (14, 14)
  { id: 'b_dt_ne_1', x: 16, z: 16, w: 10, d: 10, h: 24, kind: 'office', color: '#1e293b' },
  { id: 'b_dt_ne_2', x: 9, z: 10, w: 6, d: 7, h: 11, kind: 'shop', color: '#0ea5e9' },
  // Downtown quadrant SW (-14, -14)
  { id: 'b_dt_sw_1', x: -16, z: -15, w: 10, d: 9, h: 18, kind: 'office', color: '#334155' },
  { id: 'b_dt_sw_2', x: -9, z: -10, w: 6, d: 6, h: 10, kind: 'shop', color: '#6366f1' },
  // Downtown quadrant SE (14, -14)
  { id: 'b_dt_se_1', x: 16, z: -16, w: 9, d: 10, h: 22, kind: 'office', color: '#1e293b' },
  { id: 'b_dt_se_2', x: 9, z: -10, w: 6, d: 6, h: 12, kind: 'shop', color: '#14b8a6' },
  // Downtown outer blocks (west & east flanks before roundabouts)
  { id: 'b_dt_flank_nw', x: -42, z: 18, w: 10, d: 12, h: 14, kind: 'office', color: '#475569' },
  { id: 'b_dt_flank_sw', x: -42, z: -18, w: 10, d: 12, h: 12, kind: 'shop', color: '#475569' },
  { id: 'b_dt_flank_ne', x: 42, z: 18, w: 10, d: 12, h: 15, kind: 'office', color: '#334155' },
  { id: 'b_dt_flank_se', x: 42, z: -18, w: 10, d: 12, h: 13, kind: 'shop', color: '#475569' },

  // North Residential & École Nord (z in [40, 78])
  { id: 'b_school_main', x: -18, z: 63, w: 20, d: 9, h: 7.5, kind: 'school', color: '#f59e0b', label: 'ÉCOLE NORD' },
  { id: 'b_res_n_1', x: 14, z: 63, w: 9, d: 8, h: 6.5, kind: 'residential', color: '#64748b' },
  { id: 'b_res_n_2', x: 26, z: 63, w: 8, d: 8, h: 6, kind: 'residential', color: '#78716c' },
  { id: 'b_res_n_3', x: -16, z: 42, w: 9, d: 7, h: 6, kind: 'residential', color: '#64748b' },
  { id: 'b_res_n_4', x: 16, z: 42, w: 9, d: 7, h: 6.5, kind: 'residential', color: '#78716c' },
  { id: 'b_res_n_5', x: -50, z: 63, w: 10, d: 9, h: 6, kind: 'residential', color: '#64748b' },
  { id: 'b_res_n_6', x: 50, z: 63, w: 10, d: 9, h: 6.5, kind: 'residential', color: '#78716c' },

  // South Commercial Center & Residential (z in [-84, -40])
  { id: 'b_mall_main', x: 0, z: -81, w: 46, d: 8, h: 8.5, kind: 'mall', color: '#0f766e', label: 'CENTRE COMMERCIAL' },
  { id: 'b_res_s_1', x: -16, z: -40, w: 9, d: 7, h: 6, kind: 'residential', color: '#64748b' },
  { id: 'b_res_s_2', x: 16, z: -40, w: 9, d: 7, h: 6, kind: 'residential', color: '#78716c' },
  { id: 'b_res_s_3', x: -50, z: -62, w: 10, d: 12, h: 6.5, kind: 'residential', color: '#64748b' },
  { id: 'b_res_s_4', x: 50, z: -62, w: 10, d: 12, h: 6.5, kind: 'residential', color: '#78716c' },

  // Urban greenery & roundabout centerpiece trees
  { id: 'tree_rb_e', x: 62, z: 0, w: 5, d: 5, h: 6, kind: 'tree', color: '#10b981' },
  { id: 'tree_rb_w', x: -62, z: 0, w: 5, d: 5, h: 6, kind: 'tree', color: '#10b981' },
  { id: 'tree_school_1', x: -30, z: 63, w: 3.5, d: 3.5, h: 5, kind: 'tree', color: '#22c55e' },
  { id: 'tree_school_2', x: -5, z: 63, w: 3.5, d: 3.5, h: 5, kind: 'tree', color: '#22c55e' },
  { id: 'tree_mall_w', x: -30, z: -68, w: 3.5, d: 3.5, h: 5, kind: 'tree', color: '#22c55e' },
  { id: 'tree_mall_e', x: 30, z: -68, w: 3.5, d: 3.5, h: 5, kind: 'tree', color: '#22c55e' },
];

const POIS: CityPoi[] = [
  {
    id: 'downtown',
    name: 'Centre-ville',
    x: 0,
    z: 0,
    zone: 'downtown',
    description: 'Grille urbaine dense, feux tricolores et piétons (35 km/h)',
  },
  {
    id: 'ring_road',
    name: 'Rocade Express',
    x: 95,
    z: 0,
    zone: 'ring_road',
    description: 'Rocade périphérique 2 voies rapide (90 km/h)',
  },
  {
    id: 'school',
    name: 'École Nord',
    x: -16,
    z: 54,
    zone: 'residential_school',
    description: 'Zone scolaire apaisée avec passages piétons (30 km/h)',
  },
  {
    id: 'residential',
    name: 'Quartier Résidentiel',
    x: 24,
    z: 72,
    zone: 'residential_school',
    description: 'Quartier résidentiel Nord (30 km/h)',
  },
  {
    id: 'parking',
    name: 'Parking Centre Commercial',
    x: 0,
    z: -62,
    zone: 'commercial_parking',
    description: 'Petit centre commercial Sud avec 5 places libres Auto-Park',
  },
];

export const CITY_MAP: CityMap = {
  bounds: { minX: -120, maxX: 120, minZ: -120, maxZ: 120 },
  nodes: NODES,
  nodeById: NODE_BY_ID,
  segments: SEGMENTS,
  buildings: BUILDINGS,
  crosswalks: CROSSWALKS,
  trafficLightPositions: TRAFFIC_LIGHT_POSITIONS,
  parkingBays: PARKING_BAYS,
  roundabouts: ROUNDABOUTS,
  pois: POIS,
};

export function getParkingBayById(bayId: string): ParkingBay | undefined {
  return CITY_MAP.parkingBays.find((b) => b.id === bayId);
}

export function getFreeParkingBays(): ParkingBay[] {
  return CITY_MAP.parkingBays.filter((b) => !b.occupied);
}

// ---------------------------------------------------------------------------
// A* Urban Road Graph Router
// ---------------------------------------------------------------------------

interface AdjacencyEdge {
  to: string;
  distanceM: number;
  travelTimeSec: number;
  speedLimitKmh: number;
  zone: ZoneType;
}

const ADJACENCY: Record<string, AdjacencyEdge[]> = {};
for (const node of NODES) {
  ADJACENCY[node.id] = [];
}
for (const segment of SEGMENTS) {
  const a = NODE_BY_ID[segment.from];
  const b = NODE_BY_ID[segment.to];
  if (!a || !b) continue;
  const dist = Math.hypot(b.x - a.x, b.z - a.z);
  const speedMs = Math.max(segment.speedLimitKmh / 3.6, 4);
  const travelTimeSec = dist / speedMs;
  ADJACENCY[segment.from].push({
    to: segment.to,
    distanceM: dist,
    travelTimeSec,
    speedLimitKmh: segment.speedLimitKmh,
    zone: segment.zone,
  });
  if (segment.bidirectional) {
    ADJACENCY[segment.to].push({
      to: segment.from,
      distanceM: dist,
      travelTimeSec,
      speedLimitKmh: segment.speedLimitKmh,
      zone: segment.zone,
    });
  }
}

export function findNearestRoadNode(x: number, z: number): RoadNode {
  let best = NODES[0];
  let bestDist = Infinity;
  for (const node of NODES) {
    const d = Math.hypot(node.x - x, node.z - z);
    if (d < bestDist) {
      bestDist = d;
      best = node;
    }
  }
  return best;
}

const MAX_SPEED_MS = 90 / 3.6;

/**
 * Compute an optimal time-weighted A* route over the urban road graph
 * from (fromX, fromZ) to (toX, toZ), densified for smooth vehicle tracking.
 */
export function computeRoute(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
): CityRoute {
  const startNode = findNearestRoadNode(fromX, fromZ);
  const goalNode = findNearestRoadNode(toX, toZ);

  // A* search minimizing travel time
  const openSet = new Set<string>([startNode.id]);
  const cameFrom: Record<string, { prevId: string; edge: AdjacencyEdge }> = {};
  const gScore: Record<string, number> = { [startNode.id]: 0 };
  const fScore: Record<string, number> = {
    [startNode.id]: Math.hypot(goalNode.x - startNode.x, goalNode.z - startNode.z) / MAX_SPEED_MS,
  };

  while (openSet.size > 0) {
    let current = '';
    let lowestF = Infinity;
    for (const id of openSet) {
      const f = fScore[id] ?? Infinity;
      if (f < lowestF) {
        lowestF = f;
        current = id;
      }
    }

    if (current === goalNode.id) break;
    openSet.delete(current);

    const neighbors = ADJACENCY[current] ?? [];
    for (const edge of neighbors) {
      const tentativeG = (gScore[current] ?? Infinity) + edge.travelTimeSec;
      if (tentativeG < (gScore[edge.to] ?? Infinity)) {
        cameFrom[edge.to] = { prevId: current, edge };
        gScore[edge.to] = tentativeG;
        const nextNode = NODE_BY_ID[edge.to];
        const h = Math.hypot(goalNode.x - nextNode.x, goalNode.z - nextNode.z) / MAX_SPEED_MS;
        fScore[edge.to] = tentativeG + h;
        openSet.add(edge.to);
      }
    }
  }

  // Reconstruct node sequence
  const pathNodes: RoadNode[] = [];
  const pathEdges: AdjacencyEdge[] = [];
  let cursor = goalNode.id;
  while (cursor !== startNode.id && cameFrom[cursor]) {
    pathNodes.push(NODE_BY_ID[cursor]);
    pathEdges.push(cameFrom[cursor].edge);
    cursor = cameFrom[cursor].prevId;
  }
  pathNodes.push(startNode);
  pathNodes.reverse();
  pathEdges.reverse();

  // Build densified waypoints (~8m spacing)
  const waypoints: RouteWaypoint[] = [];
  let totalDistanceM = 0;
  let etaSeconds = 0;

  const pushWaypoint = (x: number, z: number, speedLimitKmh: number, zone: ZoneType) => {
    const prev = waypoints[waypoints.length - 1];
    if (prev) {
      const d = Math.hypot(x - prev.x, z - prev.z);
      if (d < 0.5) return;
      totalDistanceM += d;
      etaSeconds += d / Math.max(speedLimitKmh / 3.6, 3);
    }
    waypoints.push({ x, z, speedLimitKmh, zone });
  };

  // Optional initial connector from current position to first node
  const distToStart = Math.hypot(startNode.x - fromX, startNode.z - fromZ);
  if (distToStart > 2) {
    const startZone = getZoneAt(fromX, fromZ);
    pushWaypoint(fromX, fromZ, getSpeedLimitAt(fromX, fromZ), startZone);
  }

  pushWaypoint(
    pathNodes[0].x,
    pathNodes[0].z,
    getSpeedLimitAt(pathNodes[0].x, pathNodes[0].z),
    pathNodes[0].zone,
  );

  for (let i = 0; i < pathEdges.length; i++) {
    const a = pathNodes[i];
    const b = pathNodes[i + 1];
    const edge = pathEdges[i];
    const steps = Math.max(1, Math.round(edge.distanceM / 8));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const wx = a.x + (b.x - a.x) * t;
      const wz = a.z + (b.z - a.z) * t;
      pushWaypoint(wx, wz, edge.speedLimitKmh, edge.zone);
    }
  }

  // Final connector to exact destination (toX, toZ)
  const goalZone = getZoneAt(toX, toZ);
  pushWaypoint(toX, toZ, getSpeedLimitAt(toX, toZ), goalZone);

  return {
    waypoints,
    totalDistanceM: Math.round(totalDistanceM * 10) / 10,
    etaSeconds: Math.round(etaSeconds * 10) / 10,
  };
}
