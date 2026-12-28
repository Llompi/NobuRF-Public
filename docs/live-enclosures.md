# What surrounds your board in NobuRF Live

Heat and airflow depend on what is around a board as much as on the board itself. NobuRF Live 0.3.1 lets you say
what that is, and reads it the way you set it:

| Choice | What it is | When you get it |
| --- | --- | --- |
| **Open air** | The board on a bench in room air, with no case | Every new or imported board starts here, unless a case of your own is already on the bench and still fits round it, which carries over; the demo board gets here in one pick in the Case bar |
| **Your case** | The case you drop in as a 3D file, used for its real shape, with the openings found in it | Once you drop a case file that reaches round the board |
| **Starter box** | A simple box with vents you pick by hand, labeled "not your case" | You can pick it for any board; scene files from 0.3.0 open in it |

Live opens on a real board, the [SparkFun ESP32 Thing](https://github.com/sparkfun/ESP32_Thing) (by SparkFun
Electronics, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), read from its Eagle file through KiCad
with the power of its warm parts set for one plain story: plugged into USB, Wi-Fi busy, its battery full). It opens in
a **sample case** made for it, with a 30 mm fan on the case's left opening blowing in, so the first thing you see is a
board in a case with air moving through it. Wherever the sample case is named it is named as a sample (a tag on the case
on every screen, the headline on a desktop and on an upright phone, the Case bar's **Sample case**), so it never reads
as yours: it is the case the 0.3.1 video drops, read the way a case you drop is read, with its two side openings and the
opening for the USB plug. Settled, the ESP32 (U2) and the regulator (U3) run at about 54 °C in it. **Open air** and the
starter box are one pick away in the Case bar, in the heat and air views; picking either sets the sample case aside,
and Start over in the menu brings it back (so does Z on a keyboard). A board of your own leaves the sample case and its
fan behind and opens in open air.

Its antenna is drawn in the board's own copper, so the Radio view lights that copper, and the full solve runs on it, fed
at the antenna side of the matching capacitor C8 so the copper up to C8 is solved as on the board. The reading is the
antenna itself at that pad, against 50 ohm, with C8 not included. Its best match settles at about 2.56 GHz: three fine
meshes (0.20, 0.16 and 0.1455 mm cells) agree within about 1 % on frequency, just above the 2.400 to 2.4835 GHz band,
and on the finest one it reads about -5 to -6.5 dB across the band. With C8 in series, against the ESP32's 25 ohm, the best match moves
to about 2.74 GHz. How deep the dip goes still changes with the mesh, so a finer mesh would give a closer depth
(`validation/live/esp32thing-candidate/mesh-check/fine/results/`). Live's own solve, on 0.267 mm cells, reads 2.80 GHz,
because this board's feed runs closer to the copper beside it than one cell; the panel says so for any board whose
feed does that.

On many boards the antenna is inside a radio module instead, on the module's own little board, which no board file
holds. With no antenna copper in the file there is nothing for the full solve to run on, so Live leaves the Radio view
off for that board; heat, airflow and bending work as on any other.

Pick between them under **Case** in the Hot spots view (the **Space** row), or ask your AI to call `set_case` (see
[Let your own AI drive NobuRF Live](live-agent.md)). The same bar sets **Where** the device stands (indoors in still
25 °C air, or outside in the sun) and the fan.

The Case bar sits in the view's heading. Tap a part and the answer's cards about it (the one pinned to it and the one
about the part) take the heading's place. Closing either card puts both away, and once no other part's card from that
answer is up, the heading comes back with the Case bar. Closing the card about the part leaves the part's pin on the
board; on a phone the pin's tag keeps its live number, and a tap on it brings the cards back. Switching to another
view puts an answer's cards away too, and going back to the view it was made in shows them again.

While you stay in the Hot spots view, its color scale keeps its top, so a fix such as a fan shows as cooler colors;
once the board runs cooler than that top, the legend also says how hot its hottest spot is now.

## Open air

The board sits on a bench with room air all round it and no walls you can't see. With no fan, the board loses heat
by natural convection from both faces and by radiation, and no airflow is drawn, because still room air doesn't
stream. Add a fan and it blows across the board from the side you pick, at the speed that fan size gives.

Outside in the sun, the sun falls on the board itself, and the Case bar says how many watts its top face takes in.

## Your case

Drop the case file anywhere on the page: STL, OBJ, PLY, 3MF or glTF. Live reads the case at the board's height,
finds every opening in its side walls on its own, and says where each one is and how wide. You don't pick vents;
the shape decides them.

- **The board sits on the case's standoffs** when Live finds them. When it doesn't, the note says how high it took the
  board to sit.
- **A board file with no mounting holes** gets a guessed support 3 mm in from each corner. The Flex view holds the board
  there, so its strain map is blank round each one, but no screw or ring is drawn, since nothing goes through the board.
- **A fan** goes on the opening you pick, blowing in or out. Over a grille, it blows through every hole under its
  bore, and the note counts them. Every other opening is open to the room. A fan over every opening the case has at
  board height leaves its air no way out, so the case reads as sealed, and the note says so.
- **Parts on the board's back** (on its back copper in the board file) sit under the board. They heat the board as
  any part does, but stand clear of the air over its top, so a row of header pins underneath doesn't wall off the air.
- **No fan, two or more openings:** warm air drifts in at the opening nearest the board's left end and out of the
  others, as it does in the starter box.
- **Fewer than two openings:** the case reads as sealed.
- **Holes smaller than about two air cells,** such as a microphone or button hole, can't move air in this view. The
  note lists each one, so you can see it was found.
- **Holes in the lid or floor** don't cross the air slice at the board's height, so air moves only through the side
  walls here. The note says so once.

A case the board doesn't fit inside (one that doesn't reach round it, or whose lid sits lower than its tallest part)
opens in open air, and the note says why. A solid block with no room inside stands as a starter box sized to it, as
in 0.3.0. Your case can't be picked when there is no case to use.

### When the file names no unit

Most STL files don't say whether their numbers are millimeters, centimeters or inches. When the file doesn't, Live
picks the unit whose reading fits round the board best, and the note says it is a guess: "Read in centimeters, a
guess: its file names no unit. Read it in:" followed by a button for each unit. Press another unit and the file is
read again in that unit, as one step: **Z** takes it back. A 3MF file names its own unit, so it is read in that unit
with no buttons. Your AI can do the same with `read_solid_in`.

## The starter box

The starter box is the box NobuRF Live 0.3.0 used for every board, unchanged, so a board you checked in 0.3.0 reads
the same here. Pick Sealed, A few vents or Open for its ends. It is labeled as a starter box wherever a case is named
(the Case bar, the intro card, your AI's readings and the saved scene file), with the words "not your case". Scene
files saved by 0.3.0 open in it, since that is what they were made with.

For a long board, its vents and fan are a rough guide: on a long board it can read vents, or a bigger fan, as warmer.
Dropping in your own case, or reading the board in open air, gives a closer number.

## On a phone

The board keeps the middle of the screen. Everything else sits in two bands:

- **Above the board:** the top bar, then the view's heading with its own controls, such as the Case bar and the trace
  check.
- **Below the board, in one dock above the view tabs:** the Estimated badge (tap it for the full line), the chips of
  folded panels, one open panel at a time, the latest toast, and the Drag / Hold bar.

Tap a chip, or a part's pin on the board, and that panel comes to the front while the one before folds into a chip.
Put a panel away with its ×; every × takes a 44 px tap. Turned sideways, the notes sit in a column at the left (one at
a time, the others as chips) and the heading sits in a column at the right, stopping above the Drag / Hold bar. With a
keyboard, Tab follows the screen from top to bottom.

## How we checked it

The pass rules were written and frozen before any of this was built (the freeze check,
`scripts/live/check_enclosure_freeze.ts`, holds the rules and the test file to their hashes). The 27 acceptance
checks in `tests/live_enclosure_acceptance.test.ts` hold:

- **The starter box is unchanged.** On five 0.3.0 scenarios, every part reads within 0.05 °C of 0.3.0, case air within
  0.01 °C, and air speed within 1 %.
- **Your case matches the starter box when it is the starter box.** A drawn copy of the starter box with its two vents
  cut through, loaded as your case, finds both openings within one air cell of where they are and reads every part
  within 1 °C of the starter box, with a fan and without.
- **Openings are found right:** none in a sealed box, one in the right wall at the right width for a single slot, four
  for four walls, a "too small" note for a 1 mm hole, the lid note for a lid-only hole, and the same opening on the
  same side when the file is turned 90°.
- **Air and heat are kept.** Air in equals air out within 2 %, and the watts the parts make equal the watts carried
  away within 1 %.
- **Open air follows the textbook.** With a fan across, the air over the board is within 2 % of the set speed and the
  board's film coefficient within 3 % of the laminar flat plate formula. In still air, a 1 W part settles within 10 %
  of the temperature rise the natural convection and radiation correlations give.
- **It costs about the same.** Your case's air grid has at most 1.6 times the starter box's cells, and runs in at most
  1.6 times its time.

Real case files were checked as well. Reviewers drew 154 case and board pairings (vented, sealed, domed, sloped,
grilled, round, on standoffs, turned and upside down), and each round of fixes was run against them. The app was
checked by hand on a laptop at desktop size and at seven phone sizes.

## For more accuracy

- The air is solved in one slice at the board's height. A case with vents only in its lid or floor, or a tall part
  that sends air over the board, is closer with a full 3D flow solve, which Live doesn't run yet.
- One fan at a time. A device with two fans reads as one.
- The air under the board isn't solved: its underside sheds heat by the still-air formulas. A part on the underside
  that stands in a stream of its own would read closer with a solve of that air too.
- A wrong unit guess is one press to fix: a few stock boxes drawn in inches read in centimeters first, and the Inches
  button reads them right.
