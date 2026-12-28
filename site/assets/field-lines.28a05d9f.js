/* The homepage's moving background: electric field lines leaving an antenna, drawn faintly behind the headline.
 *
 * Computed: the shape and motion of every line. The table below is a half-wave dipole solved with NobuRF
 * (site/figures/field_lines). It holds psi, a function whose contours are the dipole's E field lines, so
 * each frame draws the contours of Re(psi exp(j w t)). Neighboring lines are equal steps of psi apart.
 * Styled: the speed (one period of the 3 GHz wave takes PERIOD_SECONDS), the size on the page, the colors
 * (cyan and rose are opposite signs of psi: on each side of the antenna, the field runs around those loops
 * in opposite directions) and the fade around the recording.
 */
const TABLE = {"samplesPerWavelength":8,"axialCount":21,"rhoCount":37,"psi":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQmcfX/ou+hD9B/4E/wP/Av8BAAEAAQABAAEAAQAAAAAAAAAAAAAAAAAAInoRbftK9ir4GPoP/Ar9CP4G/gX/BP8D/wL/Av8C/wL/AQABAAEAAQABDX4GdPpb9D/0K/Ye+BX6EPsM/Ar9CP0H/gb+Bf4E/wT/A/8D/wL/Av8CAH/9ePdl80/yO/Ms9SH3GvgU+hD7DfwL/Ar9CP0H/gb+Bf4F/gT/BP8E+H/3efNs8VrwSPE58i30JPYd9xj5FPoR+w77DPwL/Qn9CP0H/gf+Bv4F837yevBw72LuU+9E8DjyLvMm9SD2G/gX+RT6EfsP+w38DPwK/Qn9CP0I733veu5y7WftWu1N7kLwOPEv8yj0IvYd9xn4FvkU+hH7D/sO/Az8C/0K7H3se+x062vrYOxV7EruQO838TDyKfQk9R/2HPcZ+Bb5FPoS+xD7DvwN63zqe+p16m7qZepb61DsR+4+7zfxMPIq8yX1IfYe9xr4GPkW+RT6EvsQ6Xzpeul26XDpaOlf6lbrTexF7j3vN/Ax8ivzJ/Qj9R/2HPca+Bf5FfoU6Hzoeuh36HLoa+lj6VvqU+tL7EPuPO828DHyLPMo9CT1IfYe9xv4GfgX6Hvneuh36HPobehm6F/pV+pQ60nsQu487zbwMfIt8yn0JfUi9h/3Hfca53vneud453Tnb+dp6GLpW+lU6k3rR+1B7jvvNvAy8S3zKvQm9SP1IPYe53vneud453XncOdr52XoX+lY6lLrS+xF7UDuO+828DLxLvIq8yf0JPUi53vneud553bncudt52foYehb6VXqT+tK7ETtP+467zbwMvEu8ivzKPQl5nvmeuZ55nbnc+du52nnZOhe6FnpU+pO60jsQ+0/7jrvNvAy8S/yLPMp5nvme+Z55nfmdOdw52vnZuhh6FzpVupR6kzrR+xC7T7uOu828DPxL/Is53vme+d55nfmdOdx523naOdj6F7oWelU6k/rS+xG7ULuPu868DbwM/Ew53vne+d653jndedy527naudl6GHoXOlX6VLqTutJ7EXtQe497zrwNvEz53vne+d653jndudz52/na+dn6GPoXuha6VXqUetM60jsRO1A7j3vOfA253vne+d653jndudz53Dnbedp52XoYehc6VjqVOpP60vsR+1E7UDuPe8553vne+d653nnd+d053Hnbudq6GfoY+he6VrpVupS607rSuxH7UPuP+486Hvne+d653nnd+d153Lnb+ds6GjoZOhg6V3pWepV6lHrTexJ7EbtQu4/6Hzoe+h76HnoeOh16HPocOht6GroZuhi6V/pW+lX6lPrUOtM7EjtRe1C6Hzoe+h76HroeOh26HTocehu6GvoaOhk6WDpXelZ6lbqUutO7EvsSO1E6XzofOh76HroeOh36HTocuhv6Gzoaehm6WLpX+lb6ljqVOtR603sSu1H6XzpfOl76Xrpeel36HXoc+hw6G3oauln6WTpYOld6lrqVutT61DsTexJ6XzpfOl76Xrpeel46Xbpc+lx6W7pa+lo6WXpYulf6lzqWOpV61LrT+xM6nzqfOp86Xvpeul46XbpdOly6W/pbelq6WfpZOlh6l3qWupX61TrUexO6nzqfOp86nvqeup46nfpdelz6XDpbulr6WjpZepi6l/qXOpZ61brU+xQ633qfOp86nvqeup56nfqdepz6nHqb+ps6mnqZupk6mHqXupb61jrVexS633rfet863zre+t56njqdup06nLqcOpt6mrqaOpl6mLqX+tc61rrV+xU633rfet863zre+t663jrd+t163PqcOpu6mzqaepm6mTrYete61vrWexW7H3sfex97Hzse+x663nrd+t163Prcetv623rauto62XrYutg613rWuxX7H3sfex97Hzse+x67HnseOx263Trcutw627ra+tp62brZOth617rXOxZ7X7tfe197X3tfOx77HnseOx27HXsc+tx62/rbOtq62frZeti62DsXexb"};

const PERIOD_SECONDS = 18;
const FRAME_INTERVAL_MS = 1000 / 30;
const CELL_PX = 8;
const LEVELS = [0.2, 0.6];
const COLORS = { positive: '98 205 232', negative: '240 97 128' };
/** Each line is a fine core over a wide, dim halo, so it reads as light rather than ink. */
const PASSES = [{ width: 7, alpha: 0.16 }, { width: 1.25, alpha: 1 }];
const STILL_PHASE = 0.9;

const wideLayout = matchMedia('(min-width: 1100px)');

function decodeTable({ psi }) {
  const bytes = Int8Array.from(atob(psi), (character) => character.charCodeAt(0));
  return Float32Array.from(bytes, (value) => value / 127);
}
const psiTable = decodeTable(TABLE);

/** psi as a phasor, `axial` along the dipole and `rho` away from it, both in wavelengths. Past the table, its edge value. */
function psiAt(axial, rho) {
  const { samplesPerWavelength, axialCount, rhoCount } = TABLE;
  const a = Math.min(Math.abs(axial) * samplesPerWavelength, axialCount - 1.001);
  const r = Math.min(Math.abs(rho) * samplesPerWavelength, rhoCount - 1.001);
  const [a0, r0] = [Math.floor(a), Math.floor(r)];
  const [u, v] = [a - a0, r - r0];
  const between = (part) => {
    const at = (da, dr) => psiTable[2 * (a0 + da + axialCount * (r0 + dr)) + part];
    return (1 - v) * ((1 - u) * at(0, 0) + u * at(1, 0)) + v * ((1 - u) * at(0, 1) + u * at(1, 1));
  };
  const [re, im] = [between(0), between(1)];
  const phase = 2 * Math.PI * Math.hypot(axial, rho);
  return [re * Math.cos(phase) + im * Math.sin(phase), im * Math.cos(phase) - re * Math.sin(phase)];
}

/** Adds the contour `values = level` to the canvas path: marching squares, one short segment per cell it crosses. */
function traceContour(context, values, columns, rows, level) {
  const crossing = (from, to) => (level - from) / (to - from);
  for (let row = 0; row < rows - 1; row++) {
    for (let column = 0; column < columns - 1; column++) {
      const n = column + columns * row;
      const [topLeft, topRight, bottomLeft, bottomRight] = [values[n], values[n + 1], values[n + columns], values[n + columns + 1]];
      const above = (topLeft > level) + (topRight > level) + (bottomLeft > level) + (bottomRight > level);
      if (above === 0 || above === 4) continue;
      const points = [];
      if (topLeft > level !== topRight > level) points.push(column + crossing(topLeft, topRight), row);
      if (topRight > level !== bottomRight > level) points.push(column + 1, row + crossing(topRight, bottomRight));
      if (bottomLeft > level !== bottomRight > level) points.push(column + crossing(bottomLeft, bottomRight), row + 1);
      if (topLeft > level !== bottomLeft > level) points.push(column, row + crossing(topLeft, bottomLeft));
      for (let p = 0; p < points.length; p += 4) {
        context.moveTo(points[p] * CELL_PX, points[p + 1] * CELL_PX);
        context.lineTo(points[p + 2] * CELL_PX, points[p + 3] * CELL_PX);
      }
    }
  }
}

/**
 * Draws the lines on `canvas`, which fills `hero`: they leave from behind `media` (the recording) and
 * travel behind the headline, to the left of the recording on a wide window and below it on a narrow one.
 * Returns setPaused(paused). The lines also hold still off screen and in a hidden tab.
 */
export function startFieldLines(canvas, hero, media, { paused }) {
  const context = canvas.getContext('2d');
  let columns, rows, psiRe, psiIm, values, strokes;
  let phase = STILL_PHASE;
  let onScreen = false;
  let frameRequest = 0;
  let lastDrawnAt = 0;

  function layOut() {
    const heroBox = hero.getBoundingClientRect();
    const mediaBox = media.getBoundingClientRect();
    if (heroBox.width === 0) return;
    // The lines are soft, so a sharper canvas would cost battery and look the same.
    const pixelRatio = Math.min(devicePixelRatio, 1.5);
    canvas.width = Math.round(heroBox.width * pixelRatio);
    canvas.height = Math.round(heroBox.height * pixelRatio);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.lineCap = 'round';

    const mediaX = mediaBox.left - heroBox.left + mediaBox.width / 2;
    const mediaY = mediaBox.top - heroBox.top + mediaBox.height / 2;
    // Beside the recording, the waves leave from its middle toward the left edge. Stacked, they leave from
    // past its right edge toward the bottom left corner, so they cross the lines of text at a slant and never underline them.
    const sourceX = wideLayout.matches ? mediaX : mediaX + mediaBox.width * 0.75;
    const [towardX, towardY] = wideLayout.matches ? [-mediaX, 0] : [-sourceX, heroBox.height - mediaY];
    const length = Math.hypot(towardX, towardY);
    const wavelengthPx = wideLayout.matches ? Math.max(300, heroBox.width * 0.28) : Math.max(250, heroBox.width * 0.4);

    columns = Math.ceil(heroBox.width / CELL_PX) + 1;
    rows = Math.ceil(heroBox.height / CELL_PX) + 1;
    psiRe = new Float32Array(columns * rows);
    psiIm = new Float32Array(columns * rows);
    values = new Float32Array(columns * rows);
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const [x, y] = [(column * CELL_PX - sourceX) / wavelengthPx, (row * CELL_PX - mediaY) / wavelengthPx];
        const n = column + columns * row;
        // The dipole stands across the direction of travel, so its strongest waves go that way.
        [psiRe[n], psiIm[n]] = psiAt((x * towardY - y * towardX) / length, (x * towardX + y * towardY) / length);
      }
    }

    // No lines over the board itself; they come up to full strength where the recording has faded out.
    const clearRadius = wideLayout.matches ? mediaBox.width * 0.3 : mediaBox.height * 0.45;
    const fullRadius = wideLayout.matches ? mediaBox.width * 0.46 : mediaBox.height * 0.75;
    const farRadius = Math.hypot(heroBox.width, heroBox.height);
    strokes = Object.values(COLORS).map((color) => {
      const gradient = context.createRadialGradient(mediaX, mediaY, clearRadius, mediaX, mediaY, farRadius);
      gradient.addColorStop(0, `rgb(${color} / 0)`);
      gradient.addColorStop((fullRadius - clearRadius) / (farRadius - clearRadius), `rgb(${color} / 1)`);
      gradient.addColorStop(1, `rgb(${color} / 0.35)`);
      return gradient;
    });
    draw();
  }

  function draw() {
    const [cosine, sine] = [Math.cos(phase), Math.sin(phase)];
    for (let n = 0; n < values.length; n++) values[n] = psiRe[n] * cosine - psiIm[n] * sine;
    context.clearRect(0, 0, columns * CELL_PX, rows * CELL_PX);
    [1, -1].forEach((sign, s) => {
      context.beginPath();
      for (const level of LEVELS) traceContour(context, values, columns, rows, sign * level);
      context.strokeStyle = strokes[s];
      for (const { width, alpha } of PASSES) {
        context.lineWidth = width;
        context.globalAlpha = alpha;
        context.stroke();
      }
    });
  }

  function step(now) {
    frameRequest = requestAnimationFrame(step);
    const elapsed = now - lastDrawnAt;
    if (elapsed < FRAME_INTERVAL_MS - 2) return;
    lastDrawnAt = now;
    // After a pause the first gap is long; the lines go on from where they stopped.
    phase += (2 * Math.PI * Math.min(elapsed, 100)) / (PERIOD_SECONDS * 1000);
    draw();
  }

  function update() {
    const shouldRun = onScreen && !paused && !document.hidden;
    if (shouldRun && !frameRequest) frameRequest = requestAnimationFrame(step);
    if (!shouldRun && frameRequest) {
      cancelAnimationFrame(frameRequest);
      frameRequest = 0;
    }
  }

  new ResizeObserver(layOut).observe(hero);
  new IntersectionObserver((entries) => { onScreen = entries.at(-1).isIntersecting; update(); }).observe(canvas);
  document.addEventListener('visibilitychange', update);
  return (nowPaused) => { paused = nowPaused; update(); };
}
