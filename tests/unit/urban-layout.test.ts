import { describe, expect, it } from "vitest";
import {
  URBAN_HORIZONTAL_ROADS,
  URBAN_ROAD_WIDTH,
  URBAN_SIDEWALK_WIDTH,
  URBAN_VERTICAL_ROADS,
  isUrbanRoadPoint,
  isUrbanSidewalkPoint,
} from "../../src/simulation/urbanLayout";

describe("urban visual layout masks", () => {
  it("classifies road centers, sidewalks, and building-lot interiors consistently", () => {
    expect(isUrbanRoadPoint(URBAN_VERTICAL_ROADS[0], 27)).toBe(true);
    expect(isUrbanRoadPoint(14, URBAN_HORIZONTAL_ROADS[0])).toBe(true);

    const sidewalkOffset = URBAN_ROAD_WIDTH / 2 + URBAN_SIDEWALK_WIDTH / 2;
    expect(isUrbanSidewalkPoint(URBAN_VERTICAL_ROADS[1] + sidewalkOffset, 25)).toBe(true);
    expect(isUrbanRoadPoint(URBAN_VERTICAL_ROADS[1] + sidewalkOffset, 25)).toBe(false);

    expect(isUrbanRoadPoint(-90, -40)).toBe(false);
    expect(isUrbanSidewalkPoint(-90, -40)).toBe(false);
  });

  it("supports inset road masks for details such as manholes", () => {
    const roadEdge = URBAN_VERTICAL_ROADS[0] + URBAN_ROAD_WIDTH / 2 - 0.2;
    expect(isUrbanRoadPoint(roadEdge, 31)).toBe(true);
    expect(isUrbanRoadPoint(roadEdge, 31, -2.4)).toBe(false);
  });
});
