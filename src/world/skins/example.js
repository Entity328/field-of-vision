// A template skin, and a working one: copy this file, change the id and the
// geometry, and register it. It is deliberately boring — a tall cone body, a
// sphere head and a hat — because everything interesting belongs in your file,
// not in this one.
//
// The contract, in full (skin.md has the long version):
//
//   id      a-z 0-9 _ - only, 1-32 characters. This is what the server relays,
//           so it has to survive a JSON round trip and a regex.
//   name    shown in the skin picker / documentation.
//   height  metres from the feet to a little above the head, where the name
//           plate hangs. This is NOT the top of your tallest part.
//   build   called once per other player; returns a Group with its feet on
//           y = 0 and its face toward +Z.
//   update  optional, called every frame with (dt, elapsedSeconds).
//
// Everything a skin creates is owned by the skin: when the player leaves the
// county, RemotePlayers disposes every mesh's geometry and material for you.
// Do not share materials between skins, and do not touch anything outside the
// group you return.
import {
  BoxGeometry,
  ConeGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
} from 'three';

export const exampleSkin = {
  id: 'example',
  name: '示例皮肤',
  author: 'your name here',
  height: 1.74,

  build({ tint = null } = {}) {
    const group = new Group();
    group.name = 'skin:example';

    // `tint` is a Color when the caller wants players to differ from each other
    // (the county hands out one per connection id). Ignoring it is allowed.
    const body = new MeshStandardMaterial({
      color: tint ? tint.clone() : 0x6f7c52,
      roughness: 0.85,
      flatShading: true,
    });
    const trim = new MeshStandardMaterial({ color: 0xd8b160, roughness: 0.5, metalness: 0.3 });

    // Body: a four-sided cone, feet at y = 0.
    const cone = new Mesh(new ConeGeometry(0.34, 1.3, 4), body);
    cone.position.y = 0.65;
    cone.castShadow = true;
    group.add(cone);

    // Head.
    const head = new Mesh(new SphereGeometry(0.19, 7, 5), body);
    head.position.y = 1.46;
    head.castShadow = true;
    group.add(head);

    // Hat: one flat box, enough to show where "up" is.
    const hat = new Mesh(new BoxGeometry(0.42, 0.05, 0.42), trim);
    hat.position.y = 1.62;
    hat.castShadow = true;
    group.add(hat);

    // Optional animation hook.
    group.userData.animate = (dt, elapsed) => {
      group.rotation.y = Math.sin(elapsed * 0.6) * 0.05;
    };

    return group;
  },
};
