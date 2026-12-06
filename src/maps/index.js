// Map registry. A map is { id, name, blurb (help text, HTML), target (landing
// pad, pad north/west), windsock, obstacles (src/sim/obstacles.js records,
// optionally pre-indexed with prepareObstacles), course (race checkpoints, or
// null), build({ renderer }) -> { group, setProgress(race), update(t) } } and
// optionally wilderness (false hides the generic shrubs, trees and hills),
// groundTint (colour multiplied onto the far ground) and attribution (HTML
// credit for the map's data). The launch pad at the origin, ground, sky and
// windsock are shared (src/render/scene.js).
import { airfield } from './airfield.js';
import { raceCourse } from './raceCourse.js';

export const MAPS = [airfield, raceCourse];

export const mapById = (id) => MAPS.find((m) => m.id === id) ?? MAPS[0];
