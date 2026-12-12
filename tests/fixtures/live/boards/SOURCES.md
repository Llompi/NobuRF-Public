# Board files for the Live import tests

Test fixtures only, used by tests/live_board_formats.test.ts. Every file here is a real tool's output.

## kicad-exports/

KiCad 10.0.8's own exports (`kicad-cli pcb export gerbers|drill|pos|ipc2581|odb`, run in the `kicad/kicad:10.0`
Docker image, default options, positions as CSV in mm for both sides) of the nine boards in `../kicad/` and
`../sensor.kicad_pcb`. The `*-gerbers.zip` files keep only the layers the bench reads (copper, Edge.Cuts,
courtyards, drill, position list, job file). The `.ipc2581.xml` files are gzipped as written.

The eight demo boards are KiCad's (CC BY-SA 4.0, see `../kicad/SOURCES.md`), so these exports are too.
`sensor` is this repo's own fixture.

## gerber-sets/

Zipped unchanged from the `packages/fixtures/boards/` folder of tracespace (https://github.com/tracespace/tracespace,
commit 64bd2ab74e6dde92aec54052893317d1b80b3ecc), each with its own license file inside:

| File | Board | Tool and age | License |
|---|---|---|---|
| arduino-uno.zip | Arduino Uno | Eagle (2010s), .cmp/.sol/.gko names, %OF, implied-decimal drill | Creative Commons Attribution Share-Alike (Arduino, version not stated) |
| bus-pirate.zip | Bus Pirate v3.6a | Eagle, .cmp/.sol names, drill with no zero rule | CC BY-SA 3.0 |
| core.zip | Particle Core | Altium-style .GTL/.GBL names, outline on .MIL | CC BY-SA 4.0 (Particle) |

## eagle/

SparkFun Eagle boards, CC BY-SA 4.0 (SparkFun's LICENSE.md):

- esp32-thing.brd: https://github.com/sparkfun/ESP32_Thing, Hardware/, commit fb2dac4c1c493854c3db8a74acc9377a38db2b4a
- ESP32_Thing_Plus.brd: https://github.com/sparkfun/ESP32_Thing_Plus, Hardware/, commit ed6d941070fa7756af6d2e24bdcfed8e27b2734a

`*.kicad-import.kicad_pcb.gz` is each board opened by KiCad 10.0.8's own Eagle importer
(`pcbnew.PCB_IO_MGR.Load(EAGLE, ...)`, saved as .kicad_pcb, gzipped): the reference the bench's Eagle reader is
checked against.

## Not committed

Third-party files whose license is unclear are read by `npm run live:board-corpus` when fetched with
`scripts/fetch_live_board_corpus.sh` (IPC's own IPC-2581 test cases, a BeagleBone Black IPC-2581 from Allegro, two
Mentor PADS ODB++ jobs). Their last results are in validation/live/board-import-corpus.json.
