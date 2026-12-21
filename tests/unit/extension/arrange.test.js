import { describe, it, expect } from "vitest";
import { DROP_ZONES, dropRegions, dropZone } from "../../../lib/extension/arrange.js";

describe("dropRegions", () => {
  it("should calculate correct left region", () => {
    const rect = { x: 0, y: 0, width: 1000, height: 800 };
    const regions = dropRegions(rect, 0.3);
    expect(regions.left).toEqual({
      x: 0,
      y: 0,
      width: 300,
      height: 800,
    });
  });

  it("should calculate correct right region", () => {
    const rect = { x: 0, y: 0, width: 1000, height: 800 };
    const regions = dropRegions(rect, 0.3);
    expect(regions.right).toEqual({
      x: 700,
      y: 0,
      width: 300,
      height: 800,
    });
  });

  it("should calculate correct top region", () => {
    const rect = { x: 0, y: 0, width: 1000, height: 800 };
    const regions = dropRegions(rect, 0.3);
    expect(regions.top).toEqual({
      x: 0,
      y: 0,
      width: 1000,
      height: 240,
    });
  });

  it("should calculate correct bottom region", () => {
    const rect = { x: 0, y: 0, width: 1000, height: 800 };
    const regions = dropRegions(rect, 0.3);
    expect(regions.bottom).toEqual({
      x: 0,
      y: 560,
      width: 1000,
      height: 240,
    });
  });

  it("should calculate correct center region", () => {
    const rect = { x: 0, y: 0, width: 1000, height: 800 };
    const regions = dropRegions(rect, 0.3);
    expect(regions.center).toEqual({
      x: 300,
      y: 240,
      width: 400,
      height: 320,
    });
  });

  it("should handle offset rectangle", () => {
    const rect = { x: 100, y: 200, width: 500, height: 400 };
    const regions = dropRegions(rect, 0.2);
    expect(regions.left.x).toBe(100);
    expect(regions.right.x).toBe(500); // 100 + 500 * 0.8
    expect(regions.top.y).toBe(200);
    expect(regions.bottom.y).toBe(520); // 200 + 400 * 0.8
  });

  it("should handle different region widths", () => {
    const rect = { x: 0, y: 0, width: 100, height: 100 };
    const regions = dropRegions(rect, 0.5);
    // With 50% region width, center should be zero size
    expect(regions.center.width).toBe(0);
    expect(regions.center.height).toBe(0);
  });

  it("should handle zero region width", () => {
    const rect = { x: 0, y: 0, width: 100, height: 100 };
    const regions = dropRegions(rect, 0);
    expect(regions.left.width).toBe(0);
    expect(regions.center.width).toBe(100);
  });
});

describe("DROP_ZONES", () => {
  it("should have all expected zone values", () => {
    expect(DROP_ZONES.LEFT).toBe("LEFT");
    expect(DROP_ZONES.RIGHT).toBe("RIGHT");
    expect(DROP_ZONES.TOP).toBe("TOP");
    expect(DROP_ZONES.BOTTOM).toBe("BOTTOM");
    expect(DROP_ZONES.CENTER).toBe("CENTER");
    expect(DROP_ZONES.NONE).toBe("NONE");
  });

  it("should be frozen", () => {
    expect(Object.isFrozen(DROP_ZONES)).toBe(true);
  });
});

describe("dropZone", () => {
  // Standard test rectangle and regions
  const rect = { x: 0, y: 0, width: 1000, height: 800 };
  const regions = dropRegions(rect, 0.3);

  it("should detect center zone", () => {
    // Center is at x: 300-700, y: 240-560
    expect(dropZone(regions, [500, 400])).toBe(DROP_ZONES.CENTER);
  });

  it("should detect left zone", () => {
    // Left is at x: 0-300, full height
    expect(dropZone(regions, [100, 400])).toBe(DROP_ZONES.LEFT);
  });

  it("should detect right zone", () => {
    // Right is at x: 700-1000, full height
    expect(dropZone(regions, [850, 400])).toBe(DROP_ZONES.RIGHT);
  });

  it("should detect top zone", () => {
    // Top is at y: 0-240, full width (but center region excludes x: 300-700)
    // So top is detected at x: 500, y: 100 only in the overlap with center
    // Let's use a corner that's clearly only in top
    expect(dropZone(regions, [500, 100])).toBe(DROP_ZONES.TOP);
  });

  it("should detect bottom zone", () => {
    // Bottom is at y: 560-800, full width
    expect(dropZone(regions, [500, 700])).toBe(DROP_ZONES.BOTTOM);
  });

  it("should return NONE when pointer is outside all regions", () => {
    expect(dropZone(regions, [-100, -100])).toBe(DROP_ZONES.NONE);
    expect(dropZone(regions, [1500, 400])).toBe(DROP_ZONES.NONE);
  });

  it("should give center priority over edges", () => {
    // Point that could be in multiple regions - center wins
    const smallRegions = dropRegions(rect, 0.4);
    // At 40%, left goes to x=400, right starts at x=600
    // Center is x: 400-600, y: 320-480
    // So point at (400, 320) is at the corner of center
    expect(dropZone(smallRegions, [500, 400])).toBe(DROP_ZONES.CENTER);
  });

  it("should give left/right priority over top/bottom", () => {
    // Top-left corner is in both left and top regions
    // Left should win
    expect(dropZone(regions, [100, 100])).toBe(DROP_ZONES.LEFT);
    // Top-right corner
    expect(dropZone(regions, [900, 100])).toBe(DROP_ZONES.RIGHT);
    // Bottom-left corner
    expect(dropZone(regions, [100, 700])).toBe(DROP_ZONES.LEFT);
    // Bottom-right corner
    expect(dropZone(regions, [900, 700])).toBe(DROP_ZONES.RIGHT);
  });
});
