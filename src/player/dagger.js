// The dagger as the walker sees it: a few boxes held low in the right hand,
// parented to the camera. No texture and no skeleton — the only motion is
// the quick thrust of a stab, driven from main.js.
import { BoxGeometry, Group, Mesh, MeshStandardMaterial } from 'three';

export function createDaggerView() {
  const group = new Group();
  group.name = 'dagger-view';
  const steel = new MeshStandardMaterial({ color: 0xcfd8de, metalness: 0.85, roughness: 0.3 });
  const grip = new MeshStandardMaterial({ color: 0x2a2c2e, roughness: 0.78 });
  const brass = new MeshStandardMaterial({ color: 0xa9813f, metalness: 0.55, roughness: 0.42 });
  const add = (material, [w, h, d], [x, y, z]) => {
    const mesh = new Mesh(new BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    mesh.frustumCulled = false;
    group.add(mesh);
  };
  // Blade points away from the eye (-Z), grip toward the walker.
  add(steel, [0.034, 0.012, 0.34], [0, 0, -0.24]);
  add(steel, [0.026, 0.010, 0.08], [0, 0, -0.45]);
  add(brass, [0.11, 0.022, 0.026], [0, 0, -0.05]);
  add(grip, [0.032, 0.034, 0.13], [0, 0, 0.03]);
  add(brass, [0.042, 0.042, 0.022], [0, 0, 0.1]);
  // The resting pose: lower right of the view, angled a little inward.
  group.position.set(0.26, -0.24, -0.46);
  group.rotation.set(0.1, 0.2, -0.26);
  return group;
}
