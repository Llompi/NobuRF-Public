# Live 0.3.1 enclosures: preregistration

Written before any build code, on 0.3.0 (`claude/release-0.3.0` at da1b3b7). The pass rules below are fixed.
They may be tightened, never loosened, after results are seen. Any change to this file or to the frozen test
file after the freeze commit is a failed run, whoever makes it (see FROZEN.sha256).

## What 0.3.0 does today (read from the code, not assumed)

- `src/live/device/meshes.ts` `importMesh`: a dropped STL/OBJ/PLY/3MF/glTF that reaches round the board becomes the
  `enclosure`. It is drawn in place of the bench box, but only its outside size is used: `caseAirRoomMm` turns it
  into a margin round the board, and the import note says "Its holes aren't read from the shape, so it starts sealed."
- `src/live/device/device.ts` `resetFlow`: the air solve (2D D2Q9 lattice Boltzmann in `physics/airflow.ts`, plane
  9 mm deep over the board) is always `boxSetup`: a rectangle board + margin, solid ring, one inlet on the left wall
  and one outlet on the right wall (mirrored when a fan turns the air round). Vents are picked by hand
  (sealed / a few vents / open) and placed centered on the end walls.
- There is no case-free mode. Hiding the case (Case button) only hides the drawing; the air still runs in the box.
- A case that doesn't fit, or a scene file missing its case shape, falls back to the bench box with a note.

## What 0.3.1 adds

`Device.surroundings`, one of:

1. **`open_air`**: no case. The board on a bench in room air. The air grid is the board plus an outside margin
   (at least 20 mm or 25 % of the board's longer side, whichever is larger) with every edge open to the room
   (ambient pressure, air free to leave). Two drives:
   - still room (default): no forced flow is solved or drawn; the board's faces use natural convection plus
     radiation (correlations below);
   - a fan blowing across from one side (the existing fan sizes): velocity in on that edge, every other edge open.
2. **`own_case`**: the person's imported case, used for its real shape:
   - slice the case mesh with the horizontal plane at the middle of the 9 mm air layer, at the board height the
     scene draws; rasterize the slice onto the air grid as wall cells (watertight wherever the slice is closed);
   - the grid covers the case plus an outside ring of room air (at least 3 cells) whose edges are open to the room;
   - openings are found, not picked: a run of open cells through the wall line that joins the inside to the outside
     ring. Each is reported (which wall, where, how wide). Openings narrower than 2 air cells are not resolved and
     are reported as too small to move air (as the 0.3.0 note says of mic and button holes);
   - drive: a fan sits over one opening the person picks (blowing in or out, as 0.3.0's fan); every other opening is
     open to the room. With no fan and at least two openings, the 0.3.0 natural draft (0.3 m/s) enters at the
     opening nearest the board's left end and leaves through the others, exactly the rule the starter box uses today.
     With fewer than two openings the case is sealed and the 0.3.0 sealed-case model applies;
   - openings in the lid or floor don't cross the slice, so this 2D view can't move air through them: the import
     note says so once.
3. **`starter_box`**: 0.3.0's box, unchanged in behavior, labeled "Starter box" wherever a case is named
   (case picks, intro card, agent JSON, scene file), with the words "not your case" on first show.

Defaults: a new or imported board starts in `open_air`; the starter box is never picked for the person. The demo
scene opens in the labeled starter box (its vent and fan beats are about a case). Scene files from 0.3.0 have no
`surroundings` and load as `starter_box`, since that is what they were made with.

Fail fast: own case can't be picked without a case (an error, not a quiet switch). A new board that the current
case doesn't reach round goes to `open_air` and the import says why (0.3.0 put the bench box in its place). A scene
file whose case shape is missing opens in `open_air` and says so.

Out of scope (YAGNI): lid/floor vents, 3D flow, moving the board inside the case, several fans, STEP import.

## Physics references the checks use

- Forced flow over the board: laminar flat plate, mean h = 0.664 Re^½ Pr^⅓ k/L (0.3.0's `airFilmCoefficient`,
  3.9 √(V/L) for air, is this formula; it stays).
- Still room air, open bench: hot face up h = 0.54 Ra_L^¼ k/L (10⁴ ≤ Ra ≤ 10⁷), hot face down h = 0.27 Ra_L^¼ k/L,
  L = area / perimeter (Incropera, horizontal plates); air properties at the film temperature; radiation
  h_r = ε σ (T_s² + T_∞²)(T_s + T_∞) with ε = 0.9 for solder mask. Below Ra = 10⁴ the 10⁴ value is used.
- Lattice Boltzmann checks: plane Poiseuille (peak 1.5 × mean) in a straight channel; mass in = mass out.

## Pass rules (each is a test in tests/live_enclosure_acceptance.test.ts)

S1. Starter box unchanged: for the five scenarios in `tests/fixtures/live/enclosure/starter_box_0.3.0.json`
    (captured from da1b3b7 before any change), each part within 0.05 °C, hottest within 0.05 °C, case air within
    0.01 °C, peak and mean air speed within 1 %, after the same ticks.
S2. Imported box = starter box: a hollow STL box with 2 mm walls whose inside matches the starter box's air grid for
    the demo board, with the two 0.3.0 vent slots cut through its end walls at board height, loaded as `own_case`:
    two openings found, on the left and right walls, each within one air cell of the 0.3.0 vent's span; with the
    demo fan on the left opening, each part within 1.0 °C of the starter box, peak and mean air speed within 10 %.
    Same with no fan (natural draft): parts within 1.0 °C.
S3. Openings found right: sealed hollow box → 0 openings, sealed; one 10 mm slot in a long wall → 1 opening on that
    wall, width 10 mm ± 1 air cell; a slot in each of the four walls → 4 openings on the right walls; a 1 mm hole →
    0 openings and a "too small" note; a hole only in the lid → 0 openings and the lid note; the same slotted case
    rotated 90° in the file → the same opening on the same board side.
S4. Mass kept: own case, fan in on one opening, two other openings: volume flow in = sum of flows out within 2 %
    after settling.
S5. Energy kept: own case with a fan, and open air with a fan across: watts in = underside loss + heat carried out
    of the grid by the air, within 1 %.
S6. Open air, fan across, no tall parts: air speed over the board within 2 % of the set speed everywhere at least
    one board-length/10 from the edges (no walls the person can't see); the board's mean film coefficient within
    3 % of the flat plate formula.
S7. Open air, still room: a demo board with a single 1 W part settles to the temperature the correlations above
    predict for a lumped board (both faces plus radiation, solved for ΔT independently in the test) within 10 %
    of ΔT.
S8. Ordering that must hold for the demo board: sealed starter box hotter than open air still; open air still
    hotter than open air with the demo fan across.
S9. Defaults and labels: a KiCad import with no case is `open_air`; the open air and own case labels never say
    "starter", and the starter box's label says "Starter box"; `surroundings` survives save and reload; a 0.3.0
    scene file loads as `starter_box`; the agent's JSON reports `surroundings` and the agent can set it.
S10. Fail fast: `withSurroundings(d, 'own_case')` with no case throws; a 160 x 99 mm board dropped into the
    demo-sized case goes to `open_air` with a note naming open air; a scene file missing its case shape opens in
    `open_air` with such a note.
S11. Cost: for the demo board, an `own_case` grid has at most 1.6 × the starter box's cells, and 100 ticks run in at
    most 1.6 × the starter box's time (best of two), measured in the same test run.

Plus the existing suite: every test green, `npm run typecheck` clean; tests outside this file may be edited only
where the behavior change above requires it, and each such edit is named in the pull request.

## Who does what

- Builder: Gemini in Antigravity on the laptop, on branch `gemini/live-enclosure-0.3.1`, from BUILDER-BRIEF.md.
- Reviewer: Mistral, a different model family from the builder and from Claude: code review and adversarial
  review of the pull request against this file, from REVIEWER-BRIEF.md.
- Referee: Claude checks the frozen hashes, runs the acceptance tests and the full suite on a clean checkout, and
  reports every run, failures included. Claude does not write build code; findings go back to the builder.
