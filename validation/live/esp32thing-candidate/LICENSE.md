# License of the board data in this folder

The solver projects and plans here (`project.json`, `plan.json` and the files written from them) carry copper read from
the SparkFun ESP32 Thing's board file. That copper is an adaptation of SparkFun's design, by SparkFun Electronics
(https://github.com/sparkfun/ESP32_Thing), under Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0,
https://creativecommons.org/licenses/by-sa/4.0/), and these files are under CC BY-SA 4.0 too.

Changed from the original: KiCad's Eagle importer read the board and filled its ground
(`validation/live/board-search/eagle_to_kicad.py`), and Live cut the copper round the antenna into a solver project.
SparkFun doesn't sponsor or endorse NobuRF.

The scripts here (`*.ts`) are NobuRF's own code, under the repository's license.
