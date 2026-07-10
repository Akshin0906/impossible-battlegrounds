export const URBAN_BUILDING_X = [-180, -90, 0, 90, 180] as const;
export const URBAN_BUILDING_Z = [-120, -40, 40, 120] as const;

export const URBAN_HORIZONTAL_ROADS = [-80, 0, 80] as const;
export const URBAN_VERTICAL_ROADS = [-135, -45, 45, 135] as const;
export const URBAN_ROAD_WIDTH = 16;
export const URBAN_SIDEWALK_WIDTH = 4.5;

export const isUrbanRoadPoint = (x: number, z: number, extraWidth = 0): boolean => {
  const halfWidth = URBAN_ROAD_WIDTH / 2 + extraWidth;
  return (
    URBAN_HORIZONTAL_ROADS.some((roadZ) => Math.abs(z - roadZ) <= halfWidth) ||
    URBAN_VERTICAL_ROADS.some((roadX) => Math.abs(x - roadX) <= halfWidth)
  );
};

export const isUrbanSidewalkPoint = (x: number, z: number): boolean => {
  const roadHalfWidth = URBAN_ROAD_WIDTH / 2;
  const outerHalfWidth = roadHalfWidth + URBAN_SIDEWALK_WIDTH;
  const besideHorizontalRoad = URBAN_HORIZONTAL_ROADS.some((roadZ) => {
    const distance = Math.abs(z - roadZ);
    return distance > roadHalfWidth && distance <= outerHalfWidth;
  });
  const besideVerticalRoad = URBAN_VERTICAL_ROADS.some((roadX) => {
    const distance = Math.abs(x - roadX);
    return distance > roadHalfWidth && distance <= outerHalfWidth;
  });
  return besideHorizontalRoad || besideVerticalRoad;
};
