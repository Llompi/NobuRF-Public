# Live's up-front demo board

`sparkfun-esp32-thing.scene.json` is the board Live opens with: the SparkFun ESP32 Thing.

- Designed by SparkFun Electronics. Source: https://github.com/sparkfun/ESP32_Thing, commit
  fb2dac4c1c493854c3db8a74acc9377a38db2b4a, Hardware/esp32-thing.brd (the Eagle file is in
  tests/fixtures/live/boards/eagle/).
- License: Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0,
  https://creativecommons.org/licenses/by-sa/4.0/), as SparkFun's `LICENSE.md` says for its hardware. A copy of that
  file is beside this one as `sparkfun-LICENSE.md`.
- **The scene file is an adaptation of SparkFun's board and is under CC BY-SA 4.0 too, not the AGPL that covers the
  rest of NobuRF Live.** Anyone may reuse it with the credit below, a note of their changes, and the same license.
- Changed from the original: KiCad 7 read the Eagle file and filled its ground, with SparkFun's keep-out lines kept
  (`validation/live/board-search/eagle_to_kicad.py`); `scripts/live/make_demo_board.ts` read that into Live's own scene
  format (outline, copper, silkscreen lettering and drawings, solder mask openings, drilled holes, its larger parts as boxes,
  and its small resistors, capacitors, buttons, crystals and fuse as simple shapes) and left off four parts that don't ship on the board (the two
  header rows J1 and J2, and L1 and L2, marked do not populate) and added the battery connector, JP2. KiCad holds the
  ground 0.50 mm back from the board's edge, where SparkFun's Eagle rule (copper to dimension) is 0.1016 mm, and fills
  it 0.20 mm from the antenna's feed track, where SparkFun's ground pour isolates 0.1778 mm (both measured in the
  converted file against the Eagle file in tests/fixtures/live/boards/eagle/; the 0.20 mm is likely KiCad's default
  0.2 mm net clearance, which wins over the pour's own 0.1778 mm). Live's antenna readings are of this converted file;
  matching SparkFun's clearances would give a closer reading. The power and height of its warm parts were set by hand.

Credit line, as the app shows it: "Board: SparkFun ESP32 Thing, by SparkFun Electronics, CC BY-SA 4.0. Read from its
Eagle file through KiCad; part powers set for this demo."

SparkFun doesn't sponsor or endorse NobuRF.
