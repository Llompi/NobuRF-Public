# Board files for the Live import tests

Test fixtures only, used by tests/live_board_formats.test.ts and tests/live_real_boards.test.ts. Every file here is a
real tool's output.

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

## real/

Openly licensed boards from outside the repo, of the kinds a visitor drops on Live: ESP32, ESP8266, nRF52 and RP2040
boards, an Arduino Uno-style board, and eleven with a 2.4 GHz antenna drawn in copper. Each is pinned to the commit it
was taken from. `npm run live:real-boards` writes what each import gives to validation/live/real-board-set.json.
The SparkFun ESP32 Thing is also the board Live opens with: `scripts/live/make_demo_board.ts` reads it into
src/live/device/demo_boards/, which carries its credit and license.

| File | Board | Source, commit | Tool | License |
|---|---|---|---|---|
| rp2040-minimal.kicad_pcb.gz | Raspberry Pi's RP2040 minimal design, updated for KiCad 7 | https://github.com/tommy-gilligan/RP2040-minimal-design, 7a3e5234447a9e01624c6a8de12d510f9e0161a7, RP2040_minimal.kicad_pcb | KiCad 7 | BSD-3-Clause (Raspberry Pi Ltd, Tommy Gilligan) |
| rp2040-minimal-gerbers.zip | the same board's fab package | same commit, gerbers.zip | KiCad 7 | BSD-3-Clause |
| olimex-esp32-c3-devkit-lipo-rev-d.kicad_pcb.gz | Olimex ESP32-C3-DevKit-Lipo rev D (ESP32-C3 module) | https://github.com/OLIMEX/ESP32-C3-DevKit-Lipo, 5d93e79d46cf3b05782d9fe0f95a8a2e1ca6abbe, HARDWARE/ESP32-C3-DevKit-Lipo_Rev_D/ | KiCad 7 | CERN-OHL-S-2.0 (Olimex) |
| olimex-esp32-devkit-lipo-rev-d.kicad_pcb.gz | Olimex ESP32-DevKit-LiPo rev D (ESP32-WROOM module) | https://github.com/OLIMEX/ESP32-DevKit-LiPo, 1ebbbb5ceaa84b1d67631d8d542d7f6128c19fc1, HARDWARE/ESP32-DevKit-LiPo-Rev.D/ | KiCad 5 | Apache-2.0 (Olimex) |
| olimex-esp32-c6-evb-rev-a.kicad_pcb.gz | Olimex ESP32-C6-EVB rev A (ESP32-C6 module, relays) | https://github.com/OLIMEX/ESP32-C6-EVB, 99d8637f4738581a250544ca1df04698de18e10e, HARDWARE/Hardware-revision-A/ | KiCad 5 | CERN-OHL-1.2 (Olimex) |
| olimex-rp2040-pico30-rev-a.kicad_pcb.gz | Olimex RP2040-PICO30 rev A (Pico-size, 4 layers) | https://github.com/OLIMEX/RP2040-PICO30, a6937dcaca37d4b517f87f02973337e7d8501641, HARDWARE/RP2040-PICO30_Rev_A/ | KiCad 5 | CERN-OHL-S-2.0 (Olimex) |
| wemos-c3-mini-clone.kicad_pcb.gz | ESP32-C3 board in the Wemos C3 mini shape, Texas_SWRA117D trace antenna | https://github.com/sergiomd4/wemos-c3mini-clone, 3aa66e0b4eefc892f6133e6fcac6fc3487a1c703, Hardware/C3_mini.kicad_pcb | KiCad 6 | CC0-1.0 |
| bresser-esp32-pico-d4.kicad_pcb.gz | ESP32-PICO-D4 weather receiver, Texas_SWRA117D trace antenna | https://github.com/Uspizig/Bresser_Weather_NEW, aca89ffc69fe93fdfd26f4d8d809a937983146ba, Hardware/Kicad/esp32PicoD4.kicad_pcb | KiCad 5 | GPL-3.0 (Uspizig) |
| uecg-rev4.kicad_pcb.gz | uECG v4 (nRF52, half-round ends), Texas_SWRA117D trace antenna | https://github.com/ultimaterobotics/uECG_v4_3_all, 51bf2375bc8996deaaa33fb7ba53c153cde925e9, pcb/uECG_rev4.kicad_pcb | KiCad 5 | MIT (ultimaterobotics) |
| uecg-base.kicad_pcb.gz | uECG base station (nRF52), Texas_SWRA117D trace antenna | same commit, ultimate_base_pcb/ultimate_base.kicad_pcb | KiCad 5 | MIT (ultimaterobotics) |
| adafruit-feather-rp2040.brd.gz | Adafruit Feather RP2040 | https://github.com/adafruit/Adafruit-Feather-RP2040-PCB, ea88166891ee0a1697a3899a5d55ab3722a2f125, Adafruit Feather RP2040.brd | Eagle | CC BY-SA (Adafruit Industries) |
| adafruit-metro-esp32-s2.brd.gz | Adafruit Metro ESP32-S2 (ESP32-S2 module, Arduino shape) | https://github.com/adafruit/Adafruit-Metro-ESP32-S2-PCB, 42dac1c66d3001a97ef5565b1fea2e842364df32, Adafruit Metro ESP32-S2.brd | Eagle | CC BY-SA 3.0 (Adafruit Industries, Limor Fried) |
| sparkfun-redboard.brd.gz | SparkFun RedBoard (Arduino Uno compatible) | https://github.com/sparkfun/RedBoard, 498b7cf536c74f1a9a3a2315bf9f8feb0d7169c9, Hardware/RedBoard.brd | Eagle | CC BY-SA 4.0 (SparkFun) |
| sparkfun-esp8266-thing-dev.brd.gz | SparkFun ESP8266 Thing Dev, TRACE_ANTENNA_2.4GHZ_25.7MM | https://github.com/sparkfun/ESP8266_Thing_Dev, e2f5277a9f49694436a95733a86f40216b845bbd, Hardware/ESP8266-Thing-Dev.brd | Eagle | CC BY-SA 4.0 (SparkFun) |
| sparkfun-blynk-board-esp8266.brd.gz | SparkFun Blynk Board ESP8266, TRACE_ANTENNA_2.4GHZ_25.7MM | https://github.com/sparkfun/Blynk_Board_ESP8266, 5e2e1e1be77f8019862451008581cd586367b83b, Hardware/SparkFun-Blynk-Board-ESP8266.brd | Eagle | CC BY-SA 4.0 (SparkFun) |
| sparkfun-nrf52832-breakout.brd.gz | SparkFun nRF52832 Breakout, TRACE_ANTENNA_2.4GHZ_15.2MM | https://github.com/sparkfun/nRF52832_Breakout, 5ec26d8fab88fd07b2bd83e1ec6898b84da76ae5, Hardware/sparkfun-nrf52832-breakout.brd | Eagle | CC BY-SA 4.0 (SparkFun) |
| sparkfun-esp8266-thing-dev.kicad_pcb.gz | SparkFun ESP8266 Thing Dev (the .brd above) read by KiCad 7.0.11's Eagle importer, zones filled by KiCad's zone filler | same commit as the .brd (its SHA-256 123a7efd...346b0b), converted by `validation/live/board-search/eagle_to_kicad.py` | KiCad 7 (from Eagle) | CC BY-SA 4.0 (SparkFun; adapted) |
| sparkfun-nrf52832-breakout.kicad_pcb.gz | SparkFun nRF52832 Breakout (the .brd above), converted the same way | same commit as the .brd (SHA-256 48b339ef...21b86f) | KiCad 7 (from Eagle) | CC BY-SA 4.0 (SparkFun; adapted) |
| electronut-bluey-v1.1.kicad_pcb.gz | Electronut Labs Bluey v1.1 (nRF52832 BLE board), TI's SWRA117D meander drawn as pads | https://github.com/electronut/ElectronutLabs-bluey, aabbe42fb05f33ec9ea40f29a127f3de87cd730a, pcb/ver1.1/bluey.kicad_pcb | KiCad 5 | CC BY 4.0 (Electronut Labs) |
| sqfmi-watchy.kicad_pcb.gz | SQFMI Watchy v3 (ESP32-S3 chip-down e-paper watch, 4 layers, 1.0 mm), SWRA117D trace antenna | https://github.com/sqfmi/watchy-hardware, 5f147972aa2148d4971f3c41fc3ce39ff8c48131, Watchy.kicad_pcb | KiCad 7 | MIT (SQFMI) |
| sparkfun-esp32-thing.kicad_pcb.gz | SparkFun ESP32 Thing (ESP32-D0WDQ6 chip-down, 2 layers, 1.6 mm), TRACE_ANTENNA_2.4GHZ_25.7MM_TUNED, ../eagle/esp32-thing.brd read by KiCad 7.0.11's Eagle importer, the maker's copper keep-out lines (Eagle layers 41 and 42) put back because the importer drops them, zones filled by KiCad's zone filler | https://github.com/sparkfun/ESP32_Thing, fb2dac4c1c493854c3db8a74acc9377a38db2b4a, Hardware/esp32-thing.brd (its SHA-256 35caa64b...b30c88), converted by `validation/live/board-search/eagle_to_kicad.py` | KiCad 7 (from Eagle) | CC BY-SA 4.0 (SparkFun; adapted) |

The KiCad boards are the files as committed, gzipped, except the three SparkFun `.kicad_pcb` files: those are KiCad's
reading of SparkFun's Eagle boards (KiCad 7.0.11's own Eagle importer, then its zone filler, so the pours have fills
and Live can solve the antenna; drawings on Eagle layers KiCad has no layer for, logos mostly, moved to Cmts.User).
They are adaptations under CC BY-SA 4.0, credited to SparkFun Electronics, and carry the same license. The Eagle boards are trimmed before gzipping: drawings
(wires, rectangles, circles, polygons, text) on layers the bench didn't read at the time are taken out (silkscreen 21/22,
names and values 25 to 28, stop, cream, keepout and restrict 29 to 43, measures, document and reference 47 to 49,
and user layers 100 and up, where the boards keep their logos as thousands of rectangles), as are library
descriptions. Copper, the Dimension layer, tDocu/bDocu bodies, pads, holes, vias and every package's own copper are
kept; when they were trimmed, each board imported exactly as its original did. Live has since begun to read layers 21,
22, 25, 26, 29, 30, 41 and 42, so an original can now show printing and mask openings that its trimmed copy lacks. The fab package keeps the copper, Edge.Cuts, drill and
position files of the original zip. The license notices these boards ask to be carried are in
[real/LICENSES.md](real/LICENSES.md).

## Not committed

Third-party files whose license is unclear are read by `npm run live:board-corpus` when fetched with
`scripts/fetch_live_board_corpus.sh` (IPC's own IPC-2581 test cases, a BeagleBone Black IPC-2581 from Allegro, two
Mentor PADS ODB++ jobs). Their last results are in validation/live/board-import-corpus.json.
