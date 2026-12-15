// The walker that has always been on these roads: two legs, a coat, two arms
// and a head, six boxes and a sphere. It is the default skin, so it is also the
// shape every unknown id falls back to.
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, SphereGeometry } from 'three';

export const walkerSkin = {
  id: 'walker',
  name: '漫游者',
  author: 'wheatfield',
  // Head top, measured from the feet, so the name plate sits just above it.
  height: 1.86,

  build({ tint = null } = {}) {
    const group = new Group();
    group.name = 'skin:walker';

    const coat = new MeshStandardMaterial({
      color: tint ? tint.clone() : 0x9d6a4e,
      roughness: 0.88,
    });
    const skin = new MeshStandardMaterial({ color: 0xd8ab84, roughness: 0.82 });
    const dark = new MeshStandardMaterial({ color: 0x30363a, roughness: 0.94 });

    const part = (geometry, material, y, x = 0, z = 0) => {
      const mesh = new Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      group.add(mesh);
      return mesh;
    };

    part(new BoxGeometry(0.18, 0.64, 0.22), dark, 0.32, -0.13);
    part(new BoxGeometry(0.18, 0.64, 0.22), dark, 0.32, 0.13);
    part(new BoxGeometry(0.52, 0.74, 0.34), coat, 1.02);
    part(new BoxGeometry(0.13, 0.52, 0.16), coat, 1.04, -0.33);
    part(new BoxGeometry(0.13, 0.52, 0.16), coat, 1.04, 0.33);
    part(new SphereGeometry(0.155, 8, 6), skin, 1.62);

    return group;
  },
};
