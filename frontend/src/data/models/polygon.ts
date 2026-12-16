import Color from "color"
import { Landmark, type LandmarkObject } from "./landmark"
import { readColor, readLabel, readList } from "../../lib/saved"
import { fillUnknownZOnPlane, is3D, type Coordinates, type Position } from "./coordinates"
import { sumOfSegments } from "./distance"
import { randomColorRGB, type ScaleUnit } from "../../lib/utils"

export type PolygonObject = {
    label: string
    landmarks: Array<LandmarkObject>
    color: string,
}

// area enclosed by the points in order: shoelace formula in 2D, Newell's method in 3D
// (the norm of the vector area, exact for a planar polygon). Unknown z are filled on its plane (fillUnknownZOnPlane).
// undefined under three points or while a position isn't known
function enclosedArea(known: (Position | null)[]): number | undefined {
    if (known.length < 3 || known.some((point) => point == null)) {
        return undefined
    }
    const points = fillUnknownZOnPlane(known as Position[])
    const normal = { x: 0, y: 0, z: 0 }
    points.forEach((current, i) => {
        const next = points[(i + 1) % points.length]!
        const z = (p: Position) => is3D(p) ? p.z : 0
        normal.x += (current.y - next.y) * (z(current) + z(next))
        normal.y += (z(current) - z(next)) * (current.x + next.x)
        normal.z += (current.x - next.x) * (current.y + next.y)
    })
    return Math.sqrt(normal.x ** 2 + normal.y ** 2 + normal.z ** 2) / 2
}

// gap in pixels under which a point or a side is on another side (rounding errors)
const SAME_PLACE = 1e-6

// which side of the line a -> b the point is on: 1 or -1, 0 on the line
function sideOf(a: Coordinates, b: Coordinates, point: Coordinates): number {
    const cross = (b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x)
    return Math.abs(cross) <= SAME_PLACE * Math.hypot(b.x - a.x, b.y - a.y) ? 0 : Math.sign(cross)
}

// true if two sides of the closed polygon cross, between landmarks or exactly at one. Sides that only touch
// (a landmark placed twice or on another side) don't, unless a part is then enclosed twice
function hasCrossingSides(points: Coordinates[]): boolean {
    const sides = points.map((point, i) => [point, points[(i + 1) % points.length]!] as const)
    const crossing = sides.some(([a, b], i) => sides.slice(i + 1).some(([c, d]) =>
        sideOf(a, b, c) * sideOf(a, b, d) < 0 && sideOf(c, d, a) * sideOf(c, d, b) < 0))
    return crossing || !isEnclosedOnce(points, sides)
}

// true if the sides go around every part of the polygon once, all in the same direction: what its area needs.
// For sides that meet only at landmarks: between the heights of two successive landmarks their order doesn't
// change, so one horizontal line there goes through all the parts
function isEnclosedOnce(points: Coordinates[], sides: (readonly [Coordinates, Coordinates])[]): boolean {
    const heights = points.map((point) => point.y).sort((a, b) => a - b)
    const turns = new Set<number>()
    heights.slice(1).forEach((bottom, i) => {
        const top = heights[i]!
        if (bottom - top <= SAME_PLACE) {
            return
        }
        const y = (top + bottom) / 2
        const met = sides
            .filter(([a, b]) => (a.y < y) != (b.y < y))
            .map(([a, b]) => ({ x: a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y), direction: b.y > a.y ? 1 : -1 }))
            .sort((a, b) => a.x - b.x)
        // times the sides go around the part on the right of each side met
        let turn = 0
        met.forEach(({ x, direction }, j) => {
            turn += direction
            const next = met[j + 1]
            if (turn != 0 && next && next.x - x > SAME_PLACE) {
                turns.add(turn)
            }
        })
    })
    return turns.size == 0 || (turns.size == 1 && (turns.has(1) || turns.has(-1)))
}

// Always closed: the last landmark is linked back to the first one. Built like a Distance,
// each landmark placed while it is selected adds a side
export class Polygon {
    label: string
    landmarks: Array<Landmark>
    color: Color
    show: boolean

    constructor(label: string, landmarks: Array<Landmark> | null = null, color: Color | null = null) {
        this.label = label
        this.landmarks = landmarks || new Array()
        this.show = true
        this.color = color || Color.rgb(randomColorRGB())
    }

    // perimeter in image units: pixels for the "px" scale, physical otherwise. undefined under three landmarks
    perimeter(scale?: ScaleUnit): number | undefined {
        if (this.landmarks.length < 3) {
            return undefined
        }
        return sumOfSegments(this.landmarks, scale == "px" ? (landmark) => landmark.pose.marker : (landmark) => landmark.position, true)
    }

    // true if two sides cross in the image: the polygon has no valid area (the parts would be subtracted or counted twice)
    sidesCross(): boolean {
        return hasCrossingSides(this.landmarks.map((landmark) => landmark.pose.marker))
    }

    // area in squared image units: pixels for the "px" scale, physical otherwise.
    // undefined under three landmarks or when sides cross
    area(scale?: ScaleUnit): number | undefined {
        if (this.sidesCross()) {
            return undefined
        }
        return enclosedArea(this.landmarks.map((landmark) => scale == "px" ? landmark.pose.marker : landmark.position))
    }

    in(landmark: Landmark | string): boolean {
        return this.landmarks.some(e => e.equals(landmark))
    }

    reset(): void {
        this.landmarks = new Array<Landmark>()
    }

    remove(landmark: Landmark | string) {
        this.landmarks = this.landmarks.filter(e => !e.equals(landmark))
    }

    getColorHEX(): string {
        return this.color.hex()
    }
    setColorHEX(color: string) {
        this.color = Color(color)
    }

    // the values (shown perimeter and area) need the calibration: Annotations.toJSON adds them
    toJSON(): PolygonObject {
        return { label: this.label, color: this.color.hex(), landmarks: this.landmarks.map((x) => x.toJSON()) }
    }

    // a saved polygon: its landmarks that can be read, a random color when it has none
    static fromJSON(jsonObject: PolygonObject | Record<string, any>) {
        const landmarks = readList(jsonObject.landmarks, Landmark.fromJSON, "landmark")
        return new Polygon(readLabel(jsonObject.label), landmarks, readColor(jsonObject.color))
    }
}
