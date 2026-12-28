/**
 * Live 0.3.1, the first view (the owner's iPhone screens of 0db850cb): the ESP32 Thing opens in its sample case with a fan,
 * framed whole in the room between the heading and its buttons above and the tools below, at every pose the opening
 * turn passes through, on phones upright and sideways and on desktops; its part labels sit off every part with their
 * leaders whole. The page's boxes are the ones the scene reads (PAGE_BOXES in scene3d.tsx), as a real browser laid them
 * out at each size (tests/fixtures/live/first_view_page_boxes.json, recorded from the built app with Playwright), and the
 * framing and labels are worked out by the same functions the scene calls.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { antennaBoxMm, caseBottomBelowBoardMm, caseOutsideMm, demoDevice, isSampleCase, surroundingsChange, surroundingsOf, tallestPartMm, type Device } from '../src/live/device/device';
import { upFrontDevice } from '../src/live/device/demo_board';
import { deviceStore } from '../src/live/device/state';
import { leaderEnd, mainPartId, onlyRequiredLabels, placeTags, segmentCrosses, type TagSpot } from '../src/live/device/tag_layout';
import { CAMERA_TARGET_Y_MM, centerInRoom, clearRoom, edgeRoomPx, FRAME_GAP_PX, fanCornersMm, frameDevice, framedCornersMm, framingMoved, lookPointOnBoard, outsideFanPlace, OPENING_POSES, openingPose, projectedBox, projectedOutline, REST_VIEW, touchOrbitLimits, wholeView, type Point3, type ScreenBox } from '../src/live/device/view_framing';
import pageBoxesBySize from './fixtures/live/first_view_page_boxes.json';
import { caseFaces } from '../src/live/device/case_faces';
import { caseOutline, caseOutlineMaterial, FAR_RIM_SHARE, rimShare, silhouetteShown } from '../src/live/device/case_outline';
import * as THREE from 'three';
import { meshRegistry } from '../src/live/device/enclosure';

const SCENE = readFileSync(new URL('../src/live/device/scene3d.tsx', import.meta.url), 'utf8');

type Recorded = { boxes: number[][]; tags: Array<{ target: string; w: number; h: number }> };
const SIZES = Object.entries(pageBoxesBySize as Record<string, Recorded>).map(([size, recorded]) => {
  const [width, height] = size.split('x').map(Number);
  return { size, width, height, boxes: recorded.boxes as ScreenBox[], tags: recorded.tags, upright: width < 600 };
});
/** The opening turn, finely: every pose it passes through. */
const TURN = Array.from({ length: 21 }, (_, k) => openingPose(k / 20));

const fromLook = ([x, y, z]: Point3): Point3 => [x, y - CAMERA_TARGET_Y_MM, z];
/** A point on the board, mm (x along its length, y across, z up from its middle), in scene mm from the look point. */
const sceneMm = (d: Device, x: number, y: number, z: number): Point3 => fromLook([x - d.board.lengthMm / 2, z, -(y - d.board.widthMm / 2)]);
const overlap = (a: ScreenBox, b: ScreenBox) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const inside = (a: ScreenBox, w: number, h: number) => a[0] >= 0 && a[1] >= 0 && a[2] <= w && a[3] <= h;
const rounded = (b: number[]) => b.map(Math.round).join(', ');

describe('Live 0.3.1 first view: the device in its sample case, framed whole clear of the page at every pose of the opening turn', () => {
  const opened = upFrontDevice();
  const inOpenAir = surroundingsChange(opened, 'open_air').device;

  it('opens in the sample case with its fan', () => {
    expect(surroundingsOf(opened)).toBe('own_case');
    expect(isSampleCase(opened)).toBe(true);
    expect(opened.fan).toMatchObject({ sizeMm: 30, blows: 'in' });
  });

  it('the opening turn ends where the fan shows its face and blades and the board\'s top still reads', () => {
    // Round 3 rested almost edge-on to the fan (a black slab); its frames 0.3 to 0.6 s into the turn read best.
    const place = outsideFanPlace(opened)!;
    const outward: Point3 = place.normal === 'x' ? [place.outSign, 0, 0] : [0, 0, place.outSign];
    const toCamera = ({ az, polar }: { az: number; polar: number }): Point3 => [Math.sin(polar) * Math.sin(az), Math.cos(polar), Math.sin(polar) * Math.cos(az)];
    const facing = (pose: { az: number; polar: number }) => { const c = toCamera(pose); return c[0] * outward[0] + c[1] * outward[1] + c[2] * outward[2]; };
    expect(facing(REST_VIEW), 'the fan\'s face toward the camera at rest').toBeGreaterThan(0.45);
    expect(facing({ az: -0.445, polar: 0.955 }), 'round 3\'s rest, for scale').toBeLessThan(0.36);
    expect(toCamera(REST_VIEW)[1], 'the board\'s top toward the camera').toBeGreaterThan(0.6);
    // The turn brings the fan's face round into view: it faces the camera more at the end than at the start.
    expect(facing(REST_VIEW)).toBeGreaterThan(facing(openingPose(0)));
  });

  /** Whether a convex outline overlaps a box (separating axes: the box's two and each outline edge's). */
  const outlineOverBox = (poly: Array<[number, number]>, b: ScreenBox) => {
    const [x0, y0, x1, y1] = [Math.min(...poly.map((p) => p[0])), Math.min(...poly.map((p) => p[1])), Math.max(...poly.map((p) => p[0])), Math.max(...poly.map((p) => p[1]))];
    if (x1 <= b[0] || x0 >= b[2] || y1 <= b[1] || y0 >= b[3]) return false;
    const corners: Array<[number, number]> = [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]];
    return !poly.some((a, k) => {
      const c = poly[(k + 1) % poly.length], nx = c[1] - a[1], ny = a[0] - c[0];
      const side = (p: [number, number]) => (p[0] - a[0]) * nx + (p[1] - a[1]) * ny;
      return corners.every((p) => side(p) >= -0.5) && poly.every((p) => side(p) <= 0.5);
    });
  };
  /** How large the device was drawn when it was fitted, as a box, into the largest clear rectangle (round 2's framing):
   *  its width at rest. */
  function widthInClearRectangle(width: number, height: number, boxes: ScreenBox[], framed: Point3[]): number {
    const at = (scale: number) => {
      const each = OPENING_POSES.map((pose) => projectedBox(width, height, framed, pose, { scale, offsetX: 0, offsetY: 0 }));
      return [Math.min(...each.map((b) => b[0])), Math.min(...each.map((b) => b[1])), Math.max(...each.map((b) => b[2])), Math.max(...each.map((b) => b[3]))];
    };
    const e1 = at(1), room = clearRoom(width, height, boxes, (e1[2] - e1[0]) / (e1[3] - e1[1]));
    let near = 0.3, far = 20;
    for (let k = 0; k < 40; k++) { const mid = (near + far) / 2, e = at(mid); if (e[2] - e[0] <= room[2] - room[0] && e[3] - e[1] <= room[3] - room[1]) far = mid; else near = mid; }
    const rest = projectedBox(width, height, framed, REST_VIEW, { scale: far, offsetX: 0, offsetY: 0 });
    return rest[2] - rest[0];
  }

  it.each(SIZES.flatMap((s) => [{ ...s, d: opened, where: 'sample case' }, { ...s, d: inOpenAir, where: 'open air' }]).map((s) => ({ ...s, label: `${s.size}, ${s.where}` })))(
    '$label: the device stays inside the screen and off the heading, its buttons and the tools through the whole turn', ({ width, height, boxes, d, upright }) => {
      const framed = framedCornersMm(d).map(fromLook);
      const fit = frameDevice(width, height, boxes, framed, OPENING_POSES);
      let widest = 0;
      for (const pose of TURN) {
        const drawn = projectedBox(width, height, framed, pose, fit), outline = projectedOutline(width, height, framed, pose, fit);
        expect(inside(drawn, width, height), `inside the screen at az ${pose.az.toFixed(2)}: ${rounded(drawn)}`).toBe(true);
        // Its outline (not its box: its empty corners may tuck in beside the heading) keeps a gap off every page box.
        for (const box of boxes) expect(outlineOverBox(outline, [box[0] - FRAME_GAP_PX + 2, box[1] - FRAME_GAP_PX + 2, box[2] + FRAME_GAP_PX - 2, box[3] + FRAME_GAP_PX - 2]), `over the page box ${rounded(box)} at az ${pose.az.toFixed(2)}: drawn ${rounded(drawn)}`).toBe(false);
        widest = Math.max(widest, drawn[2] - drawn[0]);
      }
      // It is drawn big enough to read: at least as large as when it was fitted as a box into the largest clear
      // rectangle (round 2), and on an upright phone over half the width (an SE's page in Safari leaves it least).
      const atRest = projectedBox(width, height, framed, REST_VIEW, fit), before = widthInClearRectangle(width, height, boxes, framed);
      const edgeRoom = Math.min(atRest[0], width - atRest[2]);
      console.log(`${width} x ${height}: at rest ${rounded(atRest)}, ${(100 * (atRest[2] - atRest[0]) / before).toFixed(0)} % of the width fitted in the largest clear rectangle; ${Math.round(edgeRoom)} px from the nearer side`);
      expect(atRest[2] - atRest[0]).toBeGreaterThanOrEqual(0.93 * before);
      if (upright) expect(widest / width).toBeGreaterThan(0.55);
      // It never hugs a side of the screen.
      expect(edgeRoom).toBeGreaterThanOrEqual(edgeRoomPx(width, height) - 1);
    });

  /** The labels as the scene places them at rest at one size: required first (the main chip, the antenna, the sample
   *  case), only those on a small screen, off the board's top, every part, the fan's face, the pins and the page's boxes. */
  function labelsAtRest({ width, height, boxes, tags }: (typeof SIZES)[number], d: Device, last: Array<TagSpot | null> = [], nudge = 0) {
    const framed = framedCornersMm(d).map(fromLook);
    const fit = frameDevice(width, height, boxes, framed, OPENING_POSES);
    const at = (p: Point3) => projectedBox(width, height, [p], REST_VIEW, fit);
    // The parts as drawn, round their base and their top, and each label's pin, as the scene places them.
    const parts = d.parts.filter((p) => !p.underside).map((p) => {
      const corners: Point3[] = [];
      for (const x of [p.xMm, p.xMm + p.wMm]) for (const y of [p.yMm, p.yMm + p.dMm]) for (const z of [d.board.thicknessMm / 2, d.board.thicknessMm / 2 + p.heightMm]) corners.push(sceneMm(d, x, y, z));
      return projectedBox(width, height, corners, REST_VIEW, fit);
    });
    const fanPlace = outsideFanPlace(d);
    // The fan as drawn: its convex outline on the screen.
    const fan = fanPlace ? [projectedOutline(width, height, fanCornersMm(fanPlace).map(fromLook), REST_VIEW, fit)] : [];
    const c = caseOutsideMm(d), antenna = antennaBoxMm(d)!;
    const pinOf = (target: string): Point3 => {
      if (target === 'case') return sceneMm(d, (d.board.lengthMm + c.lengthMm) / 2, d.board.widthMm / 2, c.heightMm - caseBottomBelowBoardMm(d));
      if (target === 'antenna') return sceneMm(d, antenna.xMm + antenna.lMm / 2, antenna.yMm + antenna.wMm / 2, 1);
      const p = d.parts.find((q) => q.id === target)!;
      return sceneMm(d, p.xMm + p.wMm / 2, p.yMm + p.dMm / 2, p.heightMm + 1);
    };
    const isRequired = (target: string) => target === 'case' || target === 'antenna' || target === mainPartId(d.parts);
    const ordered = [...tags.filter((t) => isRequired(t.target)), ...(onlyRequiredLabels(width, height) ? [] : tags.filter((t) => !isRequired(t.target)))];
    const wants = ordered.map((t) => { const [x, y] = at(pinOf(t.target)); return { x: x + nudge, y: y + nudge, w: t.w, h: t.h, required: isRequired(t.target) }; });
    // The board's top in cells, as the scene keeps labels off it (4 along its length, 8 across).
    const L = d.board.lengthMm, W = d.board.widthMm, cells: ScreenBox[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 8; j++) {
      const corners: Point3[] = [];
      for (const x of [(i * L) / 4, ((i + 1) * L) / 4]) for (const y of [(j * W) / 8, ((j + 1) * W) / 8]) corners.push(sceneMm(d, x, y, d.board.thicknessMm / 2));
      cells.push(projectedBox(width, height, corners, REST_VIEW, fit));
    }
    const shift = (b: ScreenBox): ScreenBox => [b[0] + nudge, b[1] + nudge, b[2] + nudge, b[3] + nudge];
    const room = { boardTop: cells.map(shift), keepOff: [...parts, ...boxes].map(shift), leaderKeepOff: parts.map(shift), solids: fan.map((poly) => poly.map(([x, y]): [number, number] => [x + nudge, y + nudge])), area: [6, 6, width - 6, height - 6] as ScreenBox };
    const places = placeTags(wants, room, last);
    return { ordered, wants, places, room, fan };
  }

  it.each(SIZES)('$size: each label sits off every part, the fan, pins and page boxes with a short leader, and the main chip, antenna and case are always labeled', (size) => {
    const { width, height } = size;
    const d = opened;
    const { ordered, wants, places, room, fan } = labelsAtRest(size, d);
    const shown = places.flatMap((found, i) => (found ? [{ place: found.box, want: wants[i], target: ordered[i].target, tier: found.spot.tier }] : []));
    console.log(`${width} x ${height}: labels shown ${shown.map((s) => `${s.target} ${rounded(s.place)} (tier ${s.tier})`).join('; ')}; left out: ${size.tags.filter((t) => !shown.some((s) => s.target === t.target)).map((t) => t.target).join(', ') || 'none'}`);
    const short = Math.min(width, height);
    for (const [i, { place, want, target, tier }] of shown.entries()) {
      expect(inside(place, width, height), `${target} on the screen`).toBe(true);
      for (const box of room.keepOff) expect(overlap(place, box), `${target} over a part, the fan or a page box ${rounded(box)}`).toBe(0);
      // Only a required label may sit over the board's top, and only where no spot off it was near enough.
      if (tier === 0) for (const box of room.boardTop) expect(overlap(place, box), `${target} over the board`).toBe(0);
      if (!want.required) expect(tier, `${target} off the board`).toBe(0);
      // Off the fan as drawn, its leader too (unless the fan covers its pin).
      for (const poly of fan) {
        expect(outlineOverBox(poly, place), `${target} over the fan`).toBe(false);
        const [lx, ly] = leaderEnd(want, place), pinCovered = outlineOverBox(poly, [want.x - 0.5, want.y - 0.5, want.x + 0.5, want.y + 0.5]);
        if (!pinCovered) for (let k = 1; k < 20; k++) {
          const px = want.x + ((lx - want.x) * k) / 20, py = want.y + ((ly - want.y) * k) / 20;
          expect(outlineOverBox(poly, [px - 0.5, py - 0.5, px + 0.5, py + 0.5]), `${target}'s leader over the fan`).toBe(false);
        }
      }
      for (const other of shown.slice(i + 1)) expect(overlap(place, other.place), `${target} over ${other.target}`).toBe(0);
      for (const pin of wants) expect(overlap(place, [pin.x - 4, pin.y - 4, pin.x + 4, pin.y + 4]), `${target} over a pin`).toBe(0);
      // The leader runs from the pin to the label's nearest edge, short enough to read as the label's (no long run across
      // the board), and through no other label.
      const [ex, ey] = leaderEnd(want, place);
      const leader = Math.hypot(ex - want.x, ey - want.y);
      expect(leader, `${target}'s leader`).toBeLessThanOrEqual(want.required ? Math.max(80, 0.2 * (short - 12)) + 1 : Math.max(46, 0.06 * (short - 12)) + 1);
      for (const other of shown) if (other.target !== target) expect(segmentCrosses(want.x, want.y, ex, ey, other.place, 0), `${target}'s leader through ${other.target}`).toBe(false);
      // A leader runs over no part but its own, and crosses no leader.
      const overParts = room.leaderKeepOff.filter((q) => !(want.x >= q[0] && want.x <= q[2] && want.y >= q[1] && want.y <= q[3]) && segmentCrosses(want.x, want.y, ex, ey, q, 0));
      expect(overParts, `${target}'s leader over other parts`).toEqual([]);
      for (const other of shown.slice(i + 1)) {
        const [ox, oy] = leaderEnd(other.want, other.place);
        const side = (x0: number, y0: number, x1: number, y1: number, px: number, py: number) => (x1 - x0) * (py - y0) - (y1 - y0) * (px - x0);
        const cross = side(other.want.x, other.want.y, ox, oy, want.x, want.y) * side(other.want.x, other.want.y, ox, oy, ex, ey) < 0 && side(want.x, want.y, ex, ey, other.want.x, other.want.y) * side(want.x, want.y, ex, ey, ox, oy) < 0;
        expect(cross, `${target}'s leader across ${other.target}'s`).toBe(false);
      }
    }
    // The main chip (U2), the antenna and the sample case are labeled at every size; a phone shows only those.
    expect(shown.map((s) => s.target).sort(), 'the required labels').toEqual(expect.arrayContaining(['U2', 'antenna', 'case']));
    if (onlyRequiredLabels(width, height)) expect(shown.map((s) => s.target).sort()).toEqual(['U2', 'antenna', 'case']);
  });

  it('phones, upright and sideways, show only the required labels; desktops may add the others where they fit with a short leader', () => {
    const phones = SIZES.filter((s) => onlyRequiredLabels(s.width, s.height)).map((s) => s.size).sort();
    expect(phones).toEqual(SIZES.filter((s) => Math.min(s.width, s.height) < 600).map((s) => s.size).sort());
    expect(SIZES.filter((s) => !onlyRequiredLabels(s.width, s.height)).every((s) => s.width >= 1280)).toBe(true);
    expect(mainPartId(opened.parts)).toBe('U2');
  });

  it('a label left out shows no pin; a label shows only once it is placed', () => {
    const css = readFileSync(new URL('../src/live/live.css', import.meta.url), 'utf8');
    // Every piece of it (the pin, the leader and the text) is hidden, not only the text.
    expect(css).toMatch(/\.device-tag:not\(\[data-crowded\]\) > \*, \.device-tag\[data-crowded='1'\] > \* \{ visibility: hidden; \}/);
    // A label the phone leaves out is marked as left out at once, so its pin never shows.
    expect(SCENE).toMatch(/for \(const a of shown\) if \(!tags\.includes\(a\) && a\.el\.dataset\.crowded !== '1'\) \{ a\.el\.dataset\.crowded = '1';/);
    // The labels wait for the opening turn and leave with Start over's.
    expect(SCENE).toMatch(/if \(!directed \|\| openingTurned\) \{/);
  });

  it('on a 360 px phone the view tabs keep one line each, so the dock above them (set off by 72px) clears the Drag / Hold bar', () => {
    // Round 3 at 360 x 640: "What it is" and "Hot spots" wrapped to two lines, the tabs grew taller than the 72px the
    // dock is set off by, and the tabs cut the bottom of the Drag / Hold bar.
    const css = readFileSync(new URL('../src/live/live.css', import.meta.url), 'utf8');
    expect(css).toMatch(/\.lens-switch \.lens-ask \{ display: inline; white-space: nowrap; \}/);
    expect(css).toMatch(/@media \(max-width: 380px\) \{ \.lens-switch button \{ font-size: 10\.5px; \} \}/);
    expect(css).toMatch(/\.phone-dock \{[^}]*bottom: calc\(max\(8px, env\(safe-area-inset-bottom\)\) \+ 72px\)/);
  });

  it('a label keeping its spot keeps the usual room off what it must stay off', () => {
    const want = { x: 100, y: 100, w: 60, h: 20, required: true };
    const room = { boardTop: [], keepOff: [] as ScreenBox[], leaderKeepOff: [], area: [0, 0, 400, 400] as ScreenBox };
    const [first] = placeTags([want], room);
    // A box drawn 1 px off the label's edge: the label no longer keeps its spot there.
    const b = first!.box;
    const [again] = placeTags([want], { ...room, keepOff: [[b[2] + 1, b[1], b[2] + 20, b[3]]] }, [first!.spot]);
    expect(again!.spot).not.toEqual(first!.spot);
  });

  it('a required label takes a nearer spot over the board rather than a long leader across it', () => {
    // A pin in the middle of a board drawn 300 px wide: off the board the label would be 150 px away; over it, beside.
    const board: ScreenBox[] = [];
    for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) board.push([50 + 30 * i, 50 + 30 * j, 80 + 30 * i, 80 + 30 * j]);
    const [placed] = placeTags([{ x: 200, y: 200, w: 60, h: 20, required: true }], { boardTop: board, keepOff: [], leaderKeepOff: [], area: [0, 0, 400, 400] });
    expect(placed!.spot.len).toBeLessThanOrEqual(80);
    expect(placed!.spot.tier).toBe(1);
    // A label that isn't required, with no short spot off the board, is left out.
    const [optional] = placeTags([{ x: 200, y: 200, w: 60, h: 20 }], { boardTop: board, keepOff: [], leaderKeepOff: [], area: [0, 0, 400, 400] });
    expect(optional).toBeNull();
  });

  it('one required label\'s spot does not push another\'s leader the long way round', () => {
    // Pin A's best spot (up and right) blocks B's only near spot; laid out the other way round both stay near.
    const a = { x: 100, y: 100, w: 80, h: 20, required: true }, b = { x: 150, y: 92, w: 80, h: 20, required: true };
    const placed = placeTags([a, b], { boardTop: [], keepOff: [], leaderKeepOff: [], area: [0, 0, 400, 400] });
    const total = placed.reduce((sum, p) => sum + p!.spot.len, 0);
    expect(total).toBeLessThanOrEqual(60);
  });

  it.each(SIZES)('$size: with the camera still, labels keep their spots over many layout passes, through a px of jitter and a font settling', (size) => {
    const d = opened;
    const first = labelsAtRest(size, d);
    let last = first.places.map((p) => p?.spot ?? null);
    for (let pass = 0; pass < 6; pass++) {
      // The framing eases by a fraction of a px and the label text's width moves as its font loads.
      const tags = size.tags.map((t) => ({ ...t, w: t.w + (pass % 2 ? 3 : -2) }));
      const again = labelsAtRest({ ...size, tags }, d, last, (pass % 3) * 0.4);
      expect(again.places.map((p) => p?.spot ?? null), `pass ${pass}`).toEqual(last);
      last = again.places.map((p) => p?.spot ?? null);
    }
  });

  it('a label never takes a place another label\'s leader runs through', () => {
    const pinA = { x: 175, y: 138 }, pinB = { x: 112, y: 148 };
    const [a, b] = placeTags([{ ...pinA, w: 60, h: 20, required: true }, { ...pinB, w: 60, h: 20, required: true }], { boardTop: [], keepOff: [], leaderKeepOff: [], area: [0, 0, 400, 400] }).map((p) => p!.box);
    const [ax, ay] = leaderEnd(pinA, a!);
    expect(segmentCrosses(pinA.x, pinA.y, ax, ay, b!, 0)).toBe(false);
    // Up and to the right of its pin, its first choice, A's leader would run through it: it stands up and to the left.
    expect(b![2]).toBeLessThan(pinB.x);
  });

  it('Start over hands the camera back to the framed opening view, after a pinch or a turn the person made', () => {
    // the owner's iPhone screens of 0db850cb showed the board about three times the framed size, cut by the screen's edges
    // at two angles: a pinch and a turn on the view (reproduced in headless Chromium), which the camera keeps until
    // Start over. Start over bumps startOvers, and the scene takes the camera back on it and frames afresh.
    const before = deviceStore.get().startOvers;
    deviceStore.reset();
    expect(deviceStore.get().startOvers).toBe(before + 1);
    const handBack = SCENE.slice(SCENE.indexOf('deviceStore.get().startOvers !== startOvers'));
    expect(handBack.slice(0, handBack.indexOf('}'))).toMatch(/directed = true; t0 = -1; framed = false; framedFrom = null; openingTurned = false;/);
  });

  it('on a wide screen the device keeps room from the right edge and sits in the middle of its space', () => {
    // Round 2 drew the case 12 px from the right edge with the space below the text column empty. The case is as tall
    // as the room between the top bar and the Drag / Hold bar lets it be at these sizes, so moving into that band would
    // only shrink it; it keeps its size, stands off the right edge and is centered in the height it has.
    for (const size of SIZES.filter((s) => s.width >= 1000)) {
      const framed = framedCornersMm(opened).map(fromLook);
      const fit = frameDevice(size.width, size.height, size.boxes, framed, OPENING_POSES);
      const atRest = projectedBox(size.width, size.height, framed, REST_VIEW, fit);
      console.log(`${size.size}: device at rest ${rounded(atRest)}`);
      expect(size.width - atRest[2], 'room at the right, past the edge room').toBeGreaterThan(edgeRoomPx(size.width, size.height) + 8);
    }
  });

  it('on a touch screen a pinch keeps the device between 0.6 and 1.5 times its framed size, and the look point on the board', () => {
    // the owner's iPhone crop of 0db850cb (and round2/repro-round2-turn-a-pinch.png): a pinch took the board three times
    // the framed size, with no limit; round 3's 2x still let a deliberate pinch run it behind the heading.
    const framedDist = REST_VIEW.dist * 0.8;
    const { minDistance, maxDistance } = touchOrbitLimits(framedDist);
    expect(framedDist / minDistance).toBeCloseTo(1.5, 6);
    expect(framedDist / maxDistance).toBeCloseTo(0.6, 6);
    // The scene sets them in one place, on any screen that takes touch (a laptop's too): at the takeover, after a board
    // change (sizeCamera sets the board's own limits there) and when the screen starts or stops taking touch.
    const limits = SCENE.slice(SCENE.indexOf('const applyOrbitLimits = () => {'), SCENE.indexOf('const takeOver = () => {'));
    expect(limits).toMatch(/if \(takesTouch\(\)\) \{ Object\.assign\(controls, touchOrbitLimits\(framedDistMm\)\); return; \}/);
    expect(limits).toMatch(/const stopTouchWatch = onTouchChange\(applyOrbitLimits\);/);
    const takeOver = SCENE.slice(SCENE.indexOf('const takeOver = () => {'), SCENE.indexOf('/** What the pointer is on'));
    expect(takeOver).toMatch(/framedDistMm = REST\.dist \* framingNow\.scale;\s*directed = false;\s*applyOrbitLimits\(\);/);
    const boardChange = SCENE.slice(SCENE.indexOf('// A board of another size'), SCENE.indexOf('boardKey = bk; buildBoard();'));
    expect(boardChange).toMatch(/sizeCamera\(size\);[\s\S]*applyOrbitLimits\(\);/);
    expect(readFileSync(new URL('../src/live/device/phone.ts', import.meta.url), 'utf8')).toMatch(/const ANY_TOUCH_QUERY = '\(any-pointer: coarse\)';/);
    const handBack = SCENE.slice(SCENE.indexOf('deviceStore.get().startOvers !== startOvers'));
    expect(handBack.slice(0, handBack.indexOf('const next'))).toMatch(/sizeCamera\(sizeShown\);/);

    // A two-finger drag can't pan the look point off the board: it is held within the board's box.
    const d = opened, L = d.board.lengthMm, W = d.board.widthMm, top = d.board.thicknessMm / 2 + tallestPartMm(d);
    expect(lookPointOnBoard([0, CAMERA_TARGET_Y_MM, 0], d)).toEqual([0, CAMERA_TARGET_Y_MM, 0]);
    expect(lookPointOnBoard([500, 90, -300], d)).toEqual([L / 2, top, -W / 2]);
    expect(lookPointOnBoard([-500, -90, 300], d)).toEqual([-L / 2, -d.board.thicknessMm / 2, W / 2]);
    expect(SCENE).toMatch(/if \(takesTouch\(\)\) \{\s*\/\/[^\n]*\s*const \[x, y, z\] = lookPointOnBoard\(/);
  });

  it('after a takeover close in on a big board, framing keeps the person\'s view rather than throwing', () => {
    const big: Device = { ...demoDevice(), board: { ...demoDevice().board, lengthMm: 300, widthMm: 200 } };
    const framed = framedCornersMm(big).map(fromLook);
    // The opening's framing of a board this big stands the camera back; it never throws.
    expect(() => frameDevice(402, 664, [], framed, OPENING_POSES)).not.toThrow();
    // Zoomed in so close that a corner is behind the camera: no new offset, the view stays as it is.
    expect(centerInRoom(402, 664, [], framed, { ...REST_VIEW, dist: 60 })).toBeNull();
    expect(centerInRoom(402, 664, [], framed, { ...REST_VIEW, dist: 900 })).not.toBeNull();
  });

  it('the first touch after the takeover moves nothing: what the framing is worked out from is taken at the takeover, and a box easing a few px frames nothing anew', () => {
    // Round 3: the view slid 1 to 116 px on the first touch, because the key the framing was taken with (the scene's own
    // camera) differed from the key after the takeover, so centerInRoom ran and placed the device apart from frameDevice.
    const size = SIZES[0], boxes = size.boxes;
    const atTakeover = { viewW: size.width, viewH: size.height, boxes, scene: null };
    const shifted = (dy: number) => ({ ...atTakeover, boxes: boxes.map((b) => [b[0], b[1] + dy, b[2], b[3] + dy] as ScreenBox) });
    // The first reframe after the takeover reads the same boxes, or the same boxes a px or seven off: no new framing,
    // wherever they stand against any grid.
    for (const dy of [0, 0.4, 3, 7.5, -7.5]) expect(framingMoved(atTakeover, shifted(dy)), `boxes ${dy} px off`).toBe(false);
    // A box that truly moves, comes or goes (a panel opening) re-centers the view; so does a new size.
    expect(framingMoved(atTakeover, shifted(8))).toBe(true);
    expect(framingMoved(atTakeover, { ...atTakeover, boxes: [...boxes, [10, 10, 200, 120]] })).toBe(true);
    expect(framingMoved(atTakeover, { ...atTakeover, viewW: size.width + 1 })).toBe(true);
    // While the camera is the scene's own, what is framed counts too, so the two never match by chance.
    expect(framingMoved(atTakeover, { ...atTakeover, scene: '["case"]' })).toBe(true);
    expect(framingMoved(null, atTakeover)).toBe(true);
    const takeOver = SCENE.slice(SCENE.indexOf('const takeOver = () => {'), SCENE.indexOf('/** What the pointer is on'));
    expect(takeOver).toMatch(/directed = false;[\s\S]*framedFrom = framingInputs\(pageBoxes\(\)\);/);
  });

  it('with no clear room left by the page, the device takes the whole view, by name', () => {
    expect(clearRoom(400, 600, [[0, 0, 400, 600]], 1)).toEqual(wholeView(400, 600));
    expect(wholeView(400, 600)).toEqual([FRAME_GAP_PX, FRAME_GAP_PX, 400 - FRAME_GAP_PX, 600 - FRAME_GAP_PX]);
  });

  it('frames clear of the ask box, a gesture caption and the view\'s own controls, measured as laid out, not as turned', () => {
    const selectors = SCENE.match(/const PAGE_BOXES = '([^']+)'/)![1].split(', ');
    for (const box of ['.ask-bar', '.gesture-caption', '.field-style-switch', '.next-steps', '.lens-legend', '.rail-panel']) expect(selectors).toContain(box);
    // The rail panels and the legend turn with the camera: their boxes are read untransformed (offset*), so a turn of the
    // view never moves the framing.
    const boxes = SCENE.slice(SCENE.indexOf('const pageBoxes = ('), SCENE.indexOf('const reframe = ('));
    expect(SCENE).toMatch(/const TURNS_WITH_CAMERA = '\.rail-panel, \.lens-legend';/);
    expect(boxes).toMatch(/if \(e\.matches\(TURNS_WITH_CAMERA\)\) \{ const r = layoutBox\(e\);/);
    // Once the person has the camera, only the page's boxes and the view's size re-frame it.
    expect(SCENE).toMatch(/scene: directed \? JSON\.stringify\(\[caseKeyOf\(d\), boardKey, partsKey, fieldRoomWanted\]\) : null/);
  });

  it('the sample case draws its outline and its openings\' rims only: no inside edges, and no edge of the near wall across the board', () => {
    const shape = meshRegistry.get(opened.enclosure!.meshId)!;
    shape.computeBoundingBox();
    const lo = shape.boundingBox!.min, hi = shape.boundingBox!.max;
    const outline = caseOutline(shape, 25);
    // The three openings (left, right, the USB plug's in front) have their rims drawn.
    expect(outline.rimEdges).toBeGreaterThanOrEqual(12);
    expect(outline.outlineEdges).toBeGreaterThanOrEqual(12);
    const edges = Array.from({ length: outline.positions.length / 6 }, (_, k) => {
      const at = (o: number): [number, number, number] => [outline.positions[6 * k + o], outline.positions[6 * k + o + 1], outline.positions[6 * k + o + 2]];
      const n = (a: Float32Array): [number, number, number] => [a[3 * k], a[3 * k + 1], a[3 * k + 2]];
      return { a: at(0), b: at(3), faceA: n(outline.faceA), faceB: n(outline.faceB), rimFacing: n(outline.rimFacing), mid: n(outline.middle) };
    });
    // Every edge drawn lies on the case's outside: an inner wall face, the lid's underside or a post draws none.
    const onOutside = (v: number[]) => [lo.x, hi.x].some((x) => Math.abs(v[0] - x) < 0.3) || [lo.y, hi.y].some((y) => Math.abs(v[1] - y) < 0.3) || [lo.z, hi.z].some((z) => Math.abs(v[2] - z) < 0.3);
    for (const e of edges) expect(onOutside(e.a) && onOutside(e.b), `edge ${e.a.map(Math.round)} to ${e.b.map(Math.round)} on the outside`).toBe(true);
    // From the resting view, the near wall's top edge (the lid over the front, +z) is hidden; the far one shows.
    const { az, polar, dist } = REST_VIEW;
    const camera: [number, number, number] = [dist * Math.sin(polar) * Math.sin(az), dist * Math.cos(polar) + hi.y, dist * Math.sin(polar) * Math.cos(az)];
    const along = (e: (typeof edges)[number], y: number, z: number) => [e.a, e.b].every((v) => Math.abs(v[1] - y) < 0.3 && Math.abs(v[2] - z) < 0.3);
    const nearTop = edges.filter((e) => along(e, hi.y, hi.z)), farTop = edges.filter((e) => along(e, hi.y, lo.z));
    expect(nearTop.length).toBeGreaterThan(0);
    for (const e of nearTop) expect(silhouetteShown(e.faceA, e.faceB, e.mid, camera), 'the near top edge').toBe(false);
    expect(farTop.some((e) => silhouetteShown(e.faceA, e.faceB, e.mid, camera)), 'the far top edge').toBe(true);
    // The rims of the openings: in full on the walls toward the camera (the left one the fan sits on, and the front),
    // fainter on the far wall, seen through the case, so it doesn't read as a frame floating inside the back wall.
    const rims = edges.filter((e) => e.rimFacing.some((v) => v !== 0));
    const farRight = rims.filter((e) => e.rimFacing[0] === 1), nearLeft = rims.filter((e) => e.rimFacing[0] === -1);
    expect(farRight.length).toBeGreaterThanOrEqual(4);
    expect(nearLeft.length).toBeGreaterThanOrEqual(4);
    for (const e of farRight) expect(rimShare(e.rimFacing, e.mid, camera)).toBe(FAR_RIM_SHARE);
    for (const e of nearLeft) expect(rimShare(e.rimFacing, e.mid, camera)).toBe(1);
    expect(FAR_RIM_SHARE).toBeLessThan(0.35);
  });

  it('the sample case is drawn as a real enclosure: its 2 mm walls read from its shape, its openings cut solid through them, and from the resting view only its near walls\' outsides and its far walls\' and floor\'s insides face the camera', () => {
    const shape = meshRegistry.get(opened.enclosure!.meshId)!;
    shape.computeBoundingBox();
    const lo = shape.boundingBox!.min, hi = shape.boundingBox!.max;
    const { outside, inside, cut, wallMm } = caseFaces(shape);
    // esp32ThingCase: walls, floor and lid 2 mm.
    expect(wallMm).toEqual([2, 2, 2, 2, 2, 2]);
    const triangles = (corners: Float32Array) => Array.from({ length: corners.length / 9 }, (_, k) => {
      const v = [0, 1, 2].map((j) => new THREE.Vector3(corners[9 * k + 3 * j], corners[9 * k + 3 * j + 1], corners[9 * k + 3 * j + 2]));
      return { v, n: new THREE.Vector3().subVectors(v[1], v[0]).cross(new THREE.Vector3().subVectors(v[2], v[0])).normalize(), mid: v[0].clone().add(v[1]).add(v[2]).divideScalar(3) };
    });
    // Every face is one of the three, and no face is lost.
    expect((outside.length + inside.length + cut.length) / 9).toBe((shape.index ? shape.index.count : shape.getAttribute('position').count) / 3);
    // The cut faces stand in the walls, at all three openings: the fan's on the left (x least), the right one, the USB
    // plug's in front (z most).
    const cuts = triangles(cut);
    const inWall = (p: THREE.Vector3) => p.x - lo.x <= 2.01 || hi.x - p.x <= 2.01 || p.z - lo.z <= 2.01 || hi.z - p.z <= 2.01;
    for (const t of cuts) expect(t.v.every(inWall), `cut face at ${t.mid.toArray().map(Math.round)}`).toBe(true);
    expect(cuts.some((t) => t.mid.x < lo.x + 2.01) && cuts.some((t) => t.mid.x > hi.x - 2.01) && cuts.some((t) => t.mid.z > hi.z - 2.01)).toBe(true);
    // From the resting view: the outside faces toward the camera are the near walls (left, front) and the lid; the inside
    // faces toward it are the far walls (right, back) and the floor. The near walls' insides never draw.
    const { az, polar, dist } = REST_VIEW;
    const camera = new THREE.Vector3(dist * Math.sin(polar) * Math.sin(az), dist * Math.cos(polar) + hi.y, dist * Math.sin(polar) * Math.cos(az));
    const facing = (corners: Float32Array) => triangles(corners).filter((t) => t.n.dot(camera.clone().sub(t.mid)) > 0);
    const side = (t: { n: THREE.Vector3 }) => (t.n.x < -0.99 ? 'x least' : t.n.x > 0.99 ? 'x most' : t.n.y > 0.99 ? 'y most' : t.n.y < -0.99 ? 'y least' : t.n.z > 0.99 ? 'z most' : t.n.z < -0.99 ? 'z least' : 'slanted');
    expect(new Set(facing(outside).map(side))).toEqual(new Set(['x least', 'y most', 'z most']));
    // An inside face toward the camera faces back into the case from a far wall or the floor: its normal -x (the right
    // wall's inside), +z (the back wall's) or +y (the floor's top).
    expect(new Set(facing(inside).map(side))).toEqual(new Set(['x least', 'y most', 'z most']));
    for (const t of facing(inside)) {
      if (side(t) === 'x least') expect(t.mid.x).toBeGreaterThan(0);
      if (side(t) === 'z most') expect(t.mid.z).toBeLessThan(0);
      if (side(t) === 'y most') expect(t.mid.y).toBeLessThan(0);
    }
  });

  it('the fan\'s airflow arrow is hidden in the Device view, so it never shows through the case wall there', () => {
    expect(SCENE).toMatch(/arrow\.userData\.fanArrow = true;/);
    // Set every frame after markPress, whose fadeCase shows the case's pieces, so nothing turns it back on.
    const loop = SCENE.slice(SCENE.indexOf('      markPress(now);'));
    expect(loop).toMatch(/^      markPress\(now\);\n(?:      \/\/.*\n)*      for \(const o of caseGroup\.children\) if \(o\.userData\.fanArrow\) o\.visible = lensShown !== 'device';/);
  });

  it('the case outline\'s shader patch fits three.js\'s line shader, and says so plainly when three.js changes it', () => {
    const material = caseOutlineMaterial(new THREE.Color(0x86cdea), 0.42, 1.5);
    const patch = (vertexShader: string, fragmentShader: string) => {
      const shader = { vertexShader, fragmentShader, uniforms: {} } as unknown as THREE.WebGLProgramParametersWithUniforms;
      material.onBeforeCompile(shader, undefined as unknown as THREE.WebGLRenderer);
      return shader;
    };
    // three.js's own line shader as installed: every piece the patch adds lands.
    const line = THREE.ShaderLib.line;
    const patched = patch(line.vertexShader, line.fragmentShader);
    expect(patched.vertexShader).toContain('attribute vec3 faceA;');
    expect(patched.vertexShader).toContain('vEdgeShare = dot(rimFacing, toCamera)');
    expect(patched.fragmentShader).toContain('alpha * vEdgeShare');
    // A shader missing one of the chunks it hooks into throws, naming the chunk, rather than drawing every edge.
    expect(() => patch(line.vertexShader.replace('#include <logdepthbuf_vertex>', ''), line.fragmentShader)).toThrow(/#include <logdepthbuf_vertex>/);
    expect(() => patch(line.vertexShader, line.fragmentShader.replace('gl_FragColor = vec4( diffuseColor.rgb, alpha );', ''))).toThrow(/gl_FragColor/);
  });
});
