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
    width: opts.width ?? (zone === 'ring_road' ? 14 : zone === 'downtown' ? 12 : 10),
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

  // East Roundabout loop (strict one-way counter-clockwise: W -> S -> E -> N -> W) + connectors
  seg('rb_e_w', 'rb_e_s', { isRoundabout: true, bidirectional: false, speedLimitKmh: 40, width: 10 }),
  seg('rb_e_s', 'rb_e_e', { isRoundabout: true, bidirectional: false, speedLimitKmh: 40, width: 10 }),
  seg('rb_e_e', 'rb_e_n', { isRoundabout: true, bidirectional: false, speedLimitKmh: 40, width: 10 }),
  seg('rb_e_n', 'rb_e_w', { isRoundabout: true, bidirectional: false, speedLimitKmh: 40, width: 10 }),
  seg('dt_e', 'rb_e_w', { speedLimitKmh: 45, width: 12 }),
  seg('rb_e_e', 'rr_e', { speedLimitKmh: 70, width: 12, zone: 'ring_road' }),
  seg('rb_e_n', 'res_e', { speedLimitKmh: 40, width: 10 }),
  seg('rb_e_s', 'com_e', { speedLimitKmh: 40, width: 10 }),

  // West Roundabout loop (strict one-way counter-clockwise: E -> N -> W -> S -> E) + connectors
  seg('rb_w_e', 'rb_w_n', { isRoundabout: true, bidirectional: false, speedLimitKmh: 40, width: 10 }),
  seg('rb_w_n', 'rb_w_w', { isRoundabout: true, bidirectional: false, speedLimitKmh: 40, width: 10 }),
  seg('rb_w_w', 'rb_w_s', { isRoundabout: true, bidirectional: false, speedLimitKmh: 40, width: 10 }),
  seg('rb_w_s', 'rb_w_e', { isRoundabout: true, bidirectional: false, speedLimitKmh: 40, width: 10 }),
  seg('dt_w', 'rb_w_e', { speedLimitKmh: 45, width: 12 }),
  seg('rb_w_w', 'rr_w', { speedLimitKmh: 70, width: 12, zone: 'ring_road' }),
  seg('rb_w_n', 'res_w', { speedLimitKmh: 40, width: 10 }),
  seg('rb_w_s', 'com_w', { speedLimitKmh: 40, width: 10 }),

  // Downtown <-> North Residential & School connectors
  seg('dt_nw', 'res_w', { zone: 'residential_school', width: 11 }),
  seg('dt_n', 'res_c', { zone: 'residential_school', width: 11 }),
  seg('dt_ne', 'res_e', { zone: 'residential_school', width: 11 }),

  // North Residential & School grid
  seg('res_w', 'res_c', { zone: 'residential_school', speedLimitKmh: 30, width: 10 }),
  seg('res_c', 'res_e', { zone: 'residential_school', speedLimitKmh: 30, width: 10 }),
  seg('res_w', 'res_nw', { zone: 'residential_school', speedLimitKmh: 30, width: 10 }),
  seg('res_c', 'res_nc', { zone: 'residential_school', speedLimitKmh: 30, width: 10 }),
  seg('res_e', 'res_ne', { zone: 'residential_school', speedLimitKmh: 30, width: 10 }),
  seg('res_nw', 'res_nc', { zone: 'residential_school', speedLimitKmh: 30, width: 10 }),
  seg('res_nc', 'res_ne', { zone: 'residential_school', speedLimitKmh: 30, width: 10 }),
  seg('res_nc', 'rr_n', { zone: 'ring_road', speedLimitKmh: 65, width: 12 }),

  // Downtown <-> South Commercial & Parking connectors
  seg('dt_sw', 'com_w', { zone: 'commercial_parking', width: 11 }),
  seg('dt_s', 'com_c', { zone: 'commercial_parking', width: 11 }),
  seg('dt_se', 'com_e', { zone: 'commercial_parking', width: 11 }),

  // South Commercial & Parking streets + wide parking aisle apron
  seg('com_w', 'com_c', { zone: 'commercial_parking', speedLimitKmh: 30, width: 11 }),
  seg('com_c', 'com_e', { zone: 'commercial_parking', speedLimitKmh: 30, width: 11 }),
  seg('com_c', 'park_c', { zone: 'commercial_parking', speedLimitKmh: 20, isParkingAisle: true, width: 11 }),
  seg('park_w', 'park_c', { zone: 'commercial_parking', speedLimitKmh: 20, isParkingAisle: true, width: 11 }),
  seg('park_c', 'park_e', { zone: 'commercial_parking', speedLimitKmh: 20, isParkingAisle: true, width: 11 }),
  seg('com_w', 'park_w', { zone: 'commercial_parking', speedLimitKmh: 20, isParkingAisle: true, width: 11 }),
  seg('com_e', 'park_e', { zone: 'commercial_parking', speedLimitKmh: 20, isParkingAisle: true, width: 11 }),
  seg('com_w', 'com_sw', { zone: 'commercial_parking', speedLimitKmh: 30, width: 10 }),
  seg('com_e', 'com_se', { zone: 'commercial_parking', speedLimitKmh: 30, width: 10 }),
  seg('com_sw', 'com_s', { zone: 'commercial_parking', speedLimitKmh: 30, width: 10 }),
  seg('com_s', 'com_se', { zone: 'commercial_parking', speedLimitKmh: 30, width: 10 }),
  seg('com_s', 'rr_s', { zone: 'ring_road', speedLimitKmh: 65, width: 12 }),

  // Rocade Périphérique 16-segment loop (90 km/h, 2-lane express)
  seg('rr_e', 'rr_ene', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_ene', 'rr_ne', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_ne', 'rr_nne', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_nne', 'rr_n', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_n', 'rr_nnw', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_nnw', 'rr_nw', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_nw', 'rr_wnw', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_wnw', 'rr_w', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_w', 'rr_wsw', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_wsw', 'rr_sw', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_sw', 'rr_ssw', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_ssw', 'rr_s', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_s', 'rr_sse', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_sse', 'rr_se', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_se', 'rr_ese', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
  seg('rr_ese', 'rr_e', { zone: 'ring_road', speedLimitKmh: 90, width: 14 }),
];

const ROUNDABOUTS: RoundaboutSpec[] = [
  { id: 'rb_east', x: 62, z: 0, radius: 10, roadWidth: 10 },
  { id: 'rb_west', x: -62, z: 0, radius: 10, roadWidth: 10 },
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
// Positioned with generous sidewalk + corner setback (~2.5-3.5m clear of widened roads)
const BUILDINGS: CityBuilding[] = [
  // Downtown quadrant NW (safe interior x in [-19.5, -8.5], z in [8.5, 19.5])
  { id: 'b_dt_nw_1', x: -16.2, z: 16.2, w: 6.5, d: 6.5, h: 20, kind: 'office', color: '#334155' },
  { id: 'b_dt_nw_2', x: -11.2, z: 11.4, w: 5.0, d: 5.2, h: 13, kind: 'shop', color: '#3b82f6' },
  // Downtown quadrant NE (safe interior x in [8.5, 19.5], z in [8.5, 19.5])
  { id: 'b_dt_ne_1', x: 16.2, z: 16.2, w: 6.5, d: 6.5, h: 24, kind: 'office', color: '#1e293b' },
  { id: 'b_dt_ne_2', x: 11.2, z: 11.4, w: 5.0, d: 5.2, h: 11, kind: 'shop', color: '#0ea5e9' },
  // Downtown quadrant SW (safe interior x in [-19.5, -8.5], z in [-19.5, -8.5])
  { id: 'b_dt_sw_1', x: -16.2, z: -16.2, w: 6.5, d: 6.5, h: 18, kind: 'office', color: '#334155' },
  { id: 'b_dt_sw_2', x: -11.2, z: -11.4, w: 5.0, d: 5.2, h: 10, kind: 'shop', color: '#6366f1' },
  // Downtown quadrant SE (safe interior x in [8.5, 19.5], z in [-19.5, -8.5])
  { id: 'b_dt_se_1', x: 16.2, z: -16.2, w: 6.5, d: 6.5, h: 22, kind: 'office', color: '#1e293b' },
  { id: 'b_dt_se_2', x: 11.2, z: -11.4, w: 5.0, d: 5.2, h: 12, kind: 'shop', color: '#14b8a6' },
  // Downtown outer blocks (west & east flanks before roundabouts)
  { id: 'b_dt_flank_nw', x: -42, z: 18, w: 8.5, d: 10, h: 14, kind: 'office', color: '#475569' },
  { id: 'b_dt_flank_sw', x: -42, z: -18, w: 8.5, d: 10, h: 12, kind: 'shop', color: '#475569' },
  { id: 'b_dt_flank_ne', x: 42, z: 18, w: 8.5, d: 10, h: 15, kind: 'office', color: '#334155' },
  { id: 'b_dt_flank_se', x: 42, z: -18, w: 8.5, d: 10, h: 13, kind: 'shop', color: '#475569' },

  // North Residential & École Nord (z in [38, 78])
  { id: 'b_school_main', x: -18, z: 63, w: 16, d: 5.0, h: 7.5, kind: 'school', color: '#f59e0b', label: 'ÉCOLE NORD' },
  { id: 'b_res_n_1', x: 13.5, z: 63, w: 7.5, d: 5.0, h: 6.5, kind: 'residential', color: '#64748b' },
  { id: 'b_res_n_2', x: 24.5, z: 63, w: 7.5, d: 5.0, h: 6, kind: 'residential', color: '#78716c' },
  { id: 'b_res_n_3', x: -16, z: 41.5, w: 8.5, d: 5.5, h: 6, kind: 'residential', color: '#64748b' },
  { id: 'b_res_n_4', x: 16, z: 41.5, w: 8.5, d: 5.5, h: 6.5, kind: 'residential', color: '#78716c' },
  { id: 'b_res_n_5', x: -51, z: 63, w: 9, d: 7, h: 6, kind: 'residential', color: '#64748b' },
  { id: 'b_res_n_6', x: 51, z: 63, w: 9, d: 7, h: 6.5, kind: 'residential', color: '#78716c' },

  // South Commercial Center (West & East wings flanking the x=0 South Rocade boulevard) & Residential
  { id: 'b_mall_west', x: -19, z: -83.5, w: 20, d: 5.6, h: 8.5, kind: 'mall', color: '#0f766e', label: 'CENTRE COMMERCIAL' },
  { id: 'b_mall_east', x: 19, z: -83.5, w: 20, d: 5.6, h: 8.5, kind: 'mall', color: '#0f766e', label: 'GALERIE SUD' },
  { id: 'b_res_s_1', x: -16, z: -39.5, w: 8.5, d: 5.5, h: 6, kind: 'residential', color: '#64748b' },
  { id: 'b_res_s_2', x: 16, z: -39.5, w: 8.5, d: 5.5, h: 6, kind: 'residential', color: '#78716c' },
  { id: 'b_res_s_3', x: -51, z: -62, w: 9, d: 10, h: 6.5, kind: 'residential', color: '#64748b' },
  { id: 'b_res_s_4', x: 51, z: -62, w: 9, d: 10, h: 6.5, kind: 'residential', color: '#78716c' },

  // Urban greenery & roundabout centerpiece trees
  { id: 'tree_rb_e', x: 62, z: 0, w: 3.6, d: 3.6, h: 6, kind: 'tree', color: '#10b981' },
  { id: 'tree_rb_w', x: -62, z: 0, w: 3.6, d: 3.6, h: 6, kind: 'tree', color: '#10b981' },
  { id: 'tree_school_1', x: -29, z: 63, w: 2.8, d: 2.8, h: 5, kind: 'tree', color: '#22c55e' },
  { id: 'tree_school_2', x: -7, z: 63, w: 2.8, d: 2.8, h: 5, kind: 'tree', color: '#22c55e' },
  { id: 'tree_mall_w', x: -33.5, z: -83.5, w: 2.4, d: 2.4, h: 5, kind: 'tree', color: '#22c55e' },
  { id: 'tree_mall_e', x: 33.5, z: -83.5, w: 2.4, d: 2.4, h: 5, kind: 'tree', color: '#22c55e' },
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
    z: 45,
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

export interface RoadProjection {
  isOnRoad: boolean;
  isInParkingLot: boolean;
  distFromCenterline: number;
  signedRightLaneError: number;
  roadHeading: number;
  halfWidth: number;
  distToCurb: number;
  nearestX: number;
  nearestZ: number;
}

export interface BuildingCollisionResult {
  x: number;
  z: number;
  hitBuilding: boolean;
  normalX: number;
  normalZ: number;
}

const PARKING_LOT_BOUNDS = {
  minX: -32,
  maxX: 32,
  minZ: -76,
  maxZ: -52,
} as const;

function clampVal(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Project world point (x, z) onto the nearest drivable surface:
 * all road segments, both circular roundabouts, and the South parking lot.
 *
 * When `heading` is provided, aligns `roadHeading` with the travel direction
 * closest to `heading` on two-way roads and computes `signedRightLaneError`
 * relative to the right-hand lane center (+2.1m city streets, +2.6m Rocade).
 */
export function projectToRoad(x: number, z: number, heading?: number): RoadProjection {
  const hasHeading = heading !== undefined && Number.isFinite(heading);
  const headX = hasHeading ? Math.cos(heading!) : 0;
  const headZ = hasHeading ? Math.sin(heading!) : 0;

  let bestOnRoad: {
    score: number;
    proj: RoadProjection;
  } | null = null;

  let bestOffRoad: {
    distToCurb: number;
    proj: RoadProjection;
  } | null = null;

  const considerCandidate = (
    proj: RoadProjection,
    alignment: number,
  ) => {
    if (proj.distToCurb >= 0) {
      // Among on-road candidates, prefer one aligned with heading & close to centerline
      const score = proj.distFromCenterline - (hasHeading ? 2.5 * alignment : 0);
      if (!bestOnRoad || score < bestOnRoad.score) {
        bestOnRoad = { score, proj };
      }
    } else {
      // Among off-road candidates, prefer the one closest to the road edge (largest distToCurb)
      if (!bestOffRoad || proj.distToCurb > bestOffRoad.distToCurb) {
        bestOffRoad = { distToCurb: proj.distToCurb, proj };
      }
    }
  };

  // 1. Check all non-roundabout road segments
  for (const segment of SEGMENTS) {
    if (segment.isRoundabout) continue;
    const a = NODE_BY_ID[segment.from];
    const b = NODE_BY_ID[segment.to];
    if (!a || !b) continue;

    const abX = b.x - a.x;
    const abZ = b.z - a.z;
    const lenSq = abX * abX + abZ * abZ;
    if (lenSq < 1e-6) continue;
    const len = Math.sqrt(lenSq);

    const t = clampVal(((x - a.x) * abX + (z - a.z) * abZ) / lenSq, 0, 1);
    const nearestX = a.x + abX * t;
    const nearestZ = a.z + abZ * t;
    const distFromCenterline = Math.hypot(x - nearestX, z - nearestZ);
    const halfWidth = segment.width * 0.5;
    const distToCurb = halfWidth - distFromCenterline;

    let dirX = abX / len;
    let dirZ = abZ / len;
    let alignment = 0;
    if (hasHeading) {
      const dot = dirX * headX + dirZ * headZ;
      if (segment.bidirectional && dot < 0) {
        dirX = -dirX;
        dirZ = -dirZ;
      }
      alignment = Math.abs(dot);
    }

    const roadHeading = Math.atan2(dirZ, dirX);
    // Right normal for dir = (dx, dz) in +X East / +Z North is (dz, -dx)
    const rightNormX = dirZ;
    const rightNormZ = -dirX;
    const lateralRight = (x - nearestX) * rightNormX + (z - nearestZ) * rightNormZ;
    const targetRightOffset = segment.zone === 'ring_road' ? 2.6 : 2.1;
    const signedRightLaneError = lateralRight - targetRightOffset;

    considerCandidate(
      {
        isOnRoad: distToCurb >= 0,
        isInParkingLot: false,
        distFromCenterline,
        signedRightLaneError,
        roadHeading,
        halfWidth,
        distToCurb,
        nearestX,
        nearestZ,
      },
      alignment,
    );
  }

  // 2. Check both circular roundabouts
  for (const rb of ROUNDABOUTS) {
    const rx = x - rb.x;
    const rz = z - rb.z;
    const r = Math.hypot(rx, rz);
    const ux = r > 1e-4 ? rx / r : 1;
    const uz = r > 1e-4 ? rz / r : 0;

    const nearestX = rb.x + ux * rb.radius;
    const nearestZ = rb.z + uz * rb.radius;
    const distFromCenterline = Math.abs(r - rb.radius);
    const halfWidth = rb.roadWidth * 0.5;
    const distToCurb = halfWidth - distFromCenterline;

    // Counter-clockwise tangent in +X East / +Z North is strictly one-way (-uz, ux)
    const dirX = -uz;
    const dirZ = ux;
    const alignment = hasHeading ? Math.max(0, dirX * headX + dirZ * headZ) : 0;

    const roadHeading = Math.atan2(dirZ, dirX);
    const rightNormX = dirZ;
    const rightNormZ = -dirX;
    const lateralRight = (x - nearestX) * rightNormX + (z - nearestZ) * rightNormZ;
    const signedRightLaneError = lateralRight - 2.1;

    considerCandidate(
      {
        isOnRoad: distToCurb >= 0,
        isInParkingLot: false,
        distFromCenterline,
        signedRightLaneError,
        roadHeading,
        halfWidth,
        distToCurb,
        nearestX,
        nearestZ,
      },
      alignment,
    );
  }

  // 3. Check the South commercial parking lot (x in [-30, 30], z in [-76, -54])
  const isInParkingLot =
    x >= PARKING_LOT_BOUNDS.minX &&
    x <= PARKING_LOT_BOUNDS.maxX &&
    z >= PARKING_LOT_BOUNDS.minZ &&
    z <= PARKING_LOT_BOUNDS.maxZ;

  const chosen: RoadProjection | null =
    (bestOnRoad as { score: number; proj: RoadProjection } | null)?.proj ??
    (bestOffRoad as { distToCurb: number; proj: RoadProjection } | null)?.proj ??
    null;

  if (isInParkingLot) {
    const distToLotEdge = Math.min(
      x - PARKING_LOT_BOUNDS.minX,
      PARKING_LOT_BOUNDS.maxX - x,
      z - PARKING_LOT_BOUNDS.minZ,
      PARKING_LOT_BOUNDS.maxZ - z,
    );
    if (chosen) {
      return {
        ...chosen,
        isOnRoad: true,
        isInParkingLot: true,
        distToCurb: Math.max(chosen.distToCurb, distToLotEdge),
      };
    }
    return {
      isOnRoad: true,
      isInParkingLot: true,
      distFromCenterline: 0,
      signedRightLaneError: 0,
      roadHeading: hasHeading ? heading! : 0,
      halfWidth: 11,
      distToCurb: distToLotEdge,
      nearestX: x,
      nearestZ: z,
    };
  }

  // Outside the parking lot: also check if the parking lot boundary is the closest drivable edge
  const clampedLotX = clampVal(x, PARKING_LOT_BOUNDS.minX, PARKING_LOT_BOUNDS.maxX);
  const clampedLotZ = clampVal(z, PARKING_LOT_BOUNDS.minZ, PARKING_LOT_BOUNDS.maxZ);
  const distToLot = Math.hypot(x - clampedLotX, z - clampedLotZ);
  if (!chosen || (!chosen.isOnRoad && -distToLot > chosen.distToCurb)) {
    return {
      isOnRoad: false,
      isInParkingLot: false,
      distFromCenterline: distToLot,
      signedRightLaneError: 0,
      roadHeading: hasHeading ? heading! : 0,
      halfWidth: 0,
      distToCurb: -distToLot,
      nearestX: clampedLotX,
      nearestZ: clampedLotZ,
    };
  }

  return chosen;
}

/**
 * Fast circle-vs-AABB check against every building in CITY_MAP.buildings.
 * Useful for JEPA trajectory arc rejection and collision assertions.
 */
export function isInsideAnyBuilding(x: number, z: number, margin = 1.1): boolean {
  const marginSq = margin * margin;
  for (const b of BUILDINGS) {
    const halfW = b.w * 0.5;
    const halfD = b.d * 0.5;
    const dx = Math.max(Math.abs(x - b.x) - halfW, 0);
    const dz = Math.max(Math.abs(z - b.z) - halfD, 0);
    if (dx * dx + dz * dz < marginSq) {
      return true;
    }
  }
  return false;
}

/**
 * Resolve circle-vs-AABB collision against every building in CITY_MAP.buildings.
 * Pushes (x, z) cleanly outside along the minimum penetration axis so a vehicle
 * can never penetrate any building wall.
 */
export function resolveBuildingCollision(
  x: number,
  z: number,
  carRadius = 1.35,
): BuildingCollisionResult {
  let cx = x;
  let cz = z;
  let hitBuilding = false;
  let accumNx = 0;
  let accumNz = 0;

  // Up to 3 passes to cleanly resolve creases between adjacent buildings
  for (let pass = 0; pass < 3; pass++) {
    let hitThisPass = false;
    for (const b of BUILDINGS) {
      const halfW = b.w * 0.5;
      const halfD = b.d * 0.5;
      const minX = b.x - halfW;
      const maxX = b.x + halfW;
      const minZ = b.z - halfD;
      const maxZ = b.z + halfD;

      const closestX = clampVal(cx, minX, maxX);
      const closestZ = clampVal(cz, minZ, maxZ);
      const dx = cx - closestX;
      const dz = cz - closestZ;
      const distSq = dx * dx + dz * dz;

      if (distSq >= carRadius * carRadius) {
        continue;
      }

      hitBuilding = true;
      hitThisPass = true;

      if (distSq > 1e-8) {
        const dist = Math.sqrt(distSq);
        const nx = dx / dist;
        const nz = dz / dist;
        const pen = carRadius - dist;
        cx += nx * pen;
        cz += nz * pen;
        accumNx += nx;
        accumNz += nz;
      } else {
        // Center is inside the AABB: push out along the minimum penetration face
        const penLeft = cx - minX;
        const penRight = maxX - cx;
        const penBottom = cz - minZ;
        const penTop = maxZ - cz;
        const minPen = Math.min(penLeft, penRight, penBottom, penTop);

        if (minPen === penLeft) {
          cx = minX - carRadius;
          accumNx -= 1;
        } else if (minPen === penRight) {
          cx = maxX + carRadius;
          accumNx += 1;
        } else if (minPen === penBottom) {
          cz = minZ - carRadius;
          accumNz -= 1;
        } else {
          cz = maxZ + carRadius;
          accumNz += 1;
        }
      }
    }
    if (!hitThisPass) break;
  }

  let normalX = 0;
  let normalZ = 0;
  if (hitBuilding) {
    const nLen = Math.hypot(accumNx, accumNz);
    if (nLen > 1e-6) {
      normalX = accumNx / nLen;
      normalZ = accumNz / nLen;
    }
  }

  return { x: cx, z: cz, hitBuilding, normalX, normalZ };
}

function hasClearSegmentToNode(x0: number, z0: number, x1: number, z1: number): boolean {
  const dist = Math.hypot(x1 - x0, z1 - z0);
  const steps = Math.max(2, Math.ceil(dist / 3));
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (isInsideAnyBuilding(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, 0.9)) {
      return false;
    }
  }
  return true;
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
 *
 * When `fromHeading` is provided, penalizes starting at a road node behind
 * the vehicle (or taking an immediate 180-degree U-turn edge) so A* prefers
 * continuing forward to the next intersection/roundabout.
 */
export function computeRoute(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  fromHeading?: number,
): CityRoute {
  const nearestStart = findNearestRoadNode(fromX, fromZ);
  const goalNode = findNearestRoadNode(toX, toZ);
  const hasHeading = fromHeading !== undefined && Number.isFinite(fromHeading);
  const headX = hasHeading ? Math.cos(fromHeading!) : 0;
  const headZ = hasHeading ? Math.sin(fromHeading!) : 0;

  // Build candidate start nodes for heading-aware multi-source A*
  const openSet = new Set<string>();
  const startSet = new Set<string>();
  const cameFrom: Record<string, { prevId: string; edge: AdjacencyEdge }> = {};
  const gScore: Record<string, number> = {};
  const fScore: Record<string, number> = {};

  if (!hasHeading) {
    openSet.add(nearestStart.id);
    startSet.add(nearestStart.id);
    gScore[nearestStart.id] = 0;
    fScore[nearestStart.id] =
      Math.hypot(goalNode.x - nearestStart.x, goalNode.z - nearestStart.z) / MAX_SPEED_MS;
  } else {
    const nearestDist = Math.hypot(nearestStart.x - fromX, nearestStart.z - fromZ);
    const maxCandidateDist = Math.max(nearestDist * 2.5 + 16, 52);
    const candidates = NODES
      .map((node) => ({ node, dist: Math.hypot(node.x - fromX, node.z - fromZ) }))
      .filter((c) => c.dist <= maxCandidateDist)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 6);

    for (const { node, dist } of candidates) {
      if (node.id !== nearestStart.id && !hasClearSegmentToNode(fromX, fromZ, node.x, node.z)) {
        continue;
      }
      let initialG = dist / 10.0;
      if (dist > 2.0) {
        const cosAngle = ((node.x - fromX) * headX + (node.z - fromZ) * headZ) / dist;
        if (cosAngle < 0) {
          // Strongly forbid reversing to a node behind the vehicle when a forward route exists
          initialG += (1 - cosAngle) * 45.0;
        } else if (cosAngle < 0.5) {
          initialG += (0.5 - cosAngle) * 4.0;
        }
      }
      openSet.add(node.id);
      startSet.add(node.id);
      gScore[node.id] = initialG;
      fScore[node.id] =
        initialG + Math.hypot(goalNode.x - node.x, goalNode.z - node.z) / MAX_SPEED_MS;
    }

    if (openSet.size === 0) {
      openSet.add(nearestStart.id);
      startSet.add(nearestStart.id);
      gScore[nearestStart.id] = 0;
      fScore[nearestStart.id] =
        Math.hypot(goalNode.x - nearestStart.x, goalNode.z - nearestStart.z) / MAX_SPEED_MS;
    }
  }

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

    const curNode = NODE_BY_ID[current];
    const isStartNode = hasHeading && startSet.has(current) && !cameFrom[current];
    let inDirX = headX;
    let inDirZ = headZ;
    if (isStartNode) {
      const dStart = Math.hypot(curNode.x - fromX, curNode.z - fromZ);
      if (dStart > 2.5) {
        inDirX = (curNode.x - fromX) / dStart;
        inDirZ = (curNode.z - fromZ) / dStart;
      }
    }

    const neighbors = ADJACENCY[current] ?? [];
    for (const edge of neighbors) {
      let edgePenalty = 0;
      if (isStartNode) {
        const nextNode = NODE_BY_ID[edge.to];
        const edx = nextNode.x - curNode.x;
        const edz = nextNode.z - curNode.z;
        const edist = Math.hypot(edx, edz);
        if (edist > 1e-4) {
          const edgeCos = (edx * inDirX + edz * inDirZ) / edist;
          if (edgeCos < -0.45) {
            // Forbid immediate 180-degree U-turn at the first intersection/highway node;
            // route legally around the block, through a roundabout, or via the next exit.
            edgePenalty = 65.0;
          }
        }
      }

      const tentativeG = (gScore[current] ?? Infinity) + edge.travelTimeSec + edgePenalty;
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
  while (cameFrom[cursor]) {
    pathNodes.push(NODE_BY_ID[cursor]);
    pathEdges.push(cameFrom[cursor].edge);
    cursor = cameFrom[cursor].prevId;
  }
  pathNodes.push(NODE_BY_ID[cursor] ?? nearestStart);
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

  // Densified initial connector from current position to first node
  const firstNode = pathNodes[0];
  const distToStart = Math.hypot(firstNode.x - fromX, firstNode.z - fromZ);
  if (distToStart > 2) {
    const startZone = getZoneAt(fromX, fromZ);
    const startLimit = getSpeedLimitAt(fromX, fromZ);
    pushWaypoint(fromX, fromZ, startLimit, startZone);
    const initSteps = Math.max(1, Math.round(distToStart / 8));
    for (let s = 1; s < initSteps; s++) {
      const t = s / initSteps;
      const wx = fromX + (firstNode.x - fromX) * t;
      const wz = fromZ + (firstNode.z - fromZ) * t;
      pushWaypoint(wx, wz, getSpeedLimitAt(wx, wz), getZoneAt(wx, wz));
    }
  }

  pushWaypoint(
    firstNode.x,
    firstNode.z,
    getSpeedLimitAt(firstNode.x, firstNode.z),
    firstNode.zone,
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

  // Densified final connector to exact destination (toX, toZ)
  const lastNode = pathNodes[pathNodes.length - 1];
  const distToGoal = Math.hypot(toX - lastNode.x, toZ - lastNode.z);
  if (distToGoal > 8) {
    const goalSteps = Math.max(1, Math.round(distToGoal / 8));
    for (let s = 1; s < goalSteps; s++) {
      const t = s / goalSteps;
      const wx = lastNode.x + (toX - lastNode.x) * t;
      const wz = lastNode.z + (toZ - lastNode.z) * t;
      pushWaypoint(wx, wz, getSpeedLimitAt(wx, wz), getZoneAt(wx, wz));
    }
  }
  const goalZone = getZoneAt(toX, toZ);
  pushWaypoint(toX, toZ, getSpeedLimitAt(toX, toZ), goalZone);

  return {
    waypoints,
    totalDistanceM: Math.round(totalDistanceM * 10) / 10,
    etaSeconds: Math.round(etaSeconds * 10) / 10,
  };
}
