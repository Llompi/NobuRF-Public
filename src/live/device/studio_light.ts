/**
 * The room the board and its parts reflect: dark, with a few soft lamps in it. Metal has no color of its own to show but
 * what it mirrors, so in an evenly lit room gold reads as flat cream; lamps with dark between them give it bright
 * streaks and deep tones that move as the board turns. The case and the bench keep the scene's own even room.
 */
import * as THREE from 'three';

/** Where each lamp hangs (a direction from the board, y up), how wide and tall it looks, its color and how bright. */
const LAMPS: Array<{ from: [number, number, number]; wide: number; tall: number; color: number; bright: number }> = [
  { from: [-0.5, 1, -0.75], wide: 7, tall: 2.6, color: 0xfff4e4, bright: 13 },
  { from: [0.85, 0.75, -0.9], wide: 2.2, tall: 5, color: 0xe6f0ff, bright: 9 },
  { from: [-1, 0.5, 0.5], wide: 3, tall: 3.4, color: 0xffeed8, bright: 6 },
  { from: [0.4, 0.8, 1], wide: 5, tall: 1.6, color: 0xeaf2ff, bright: 5 },
];
const WALLS = 0x3a3f49, FLOOR = 0x5a6070, ROOM = 20, LAMP_AWAY = 8;

/** The room as light to reflect, for a material's envMap. */
export function studioLight(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
  const room = new THREE.Scene(), made: Array<THREE.BufferGeometry | THREE.Material> = [];
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material) => { made.push(geometry, material); const m = new THREE.Mesh(geometry, material); room.add(m); return m; };
  add(new THREE.BoxGeometry(ROOM, ROOM, ROOM), new THREE.MeshBasicMaterial({ color: WALLS, side: THREE.BackSide }));
  add(new THREE.PlaneGeometry(ROOM, ROOM).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: FLOOR })).position.y = -ROOM / 2 + 0.1;
  for (const lamp of LAMPS) {
    const panel = add(new THREE.PlaneGeometry(lamp.wide, lamp.tall), new THREE.MeshBasicMaterial({ color: new THREE.Color(lamp.color).multiplyScalar(lamp.bright), side: THREE.DoubleSide }));
    panel.position.set(...lamp.from).normalize().multiplyScalar(LAMP_AWAY);
    panel.lookAt(0, 0, 0);
  }
  const pmrem = new THREE.PMREMGenerator(renderer), light = pmrem.fromScene(room, 0.02);
  pmrem.dispose();
  for (const m of made) m.dispose();
  return light;
}
