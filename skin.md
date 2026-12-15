# 自制皮肤 / Writing a skin

一个**皮肤**决定了别人在游戏里看你的样子。皮肤是纯代码：一组 Three.js 图元，没有任何模型文件、贴图或外部下载。

参考实现：

| 文件 | 说明 |
| --- | --- |
| [`src/world/skins/walker.js`](src/world/skins/walker.js) | 默认皮肤，6 个盒子 + 1 个球，140 个三角形 |
| [`src/world/skins/catgirl.js`](src/world/skins/catgirl.js) | 低多边形猫娘，34 个网格，506 个三角形 |
| [`src/world/skins/example.js`](src/world/skins/example.js) | **模板**，从这份开始改最快 |
| [`src/world/skins/index.js`](src/world/skins/index.js) | 注册表、回退逻辑、`buildSkin()` |

---

## 一、契约

皮肤就是一个对象，交给 `registerSkin()`：

```js
export const mySkin = {
  id: 'nekomimi',        // 必填
  name: '猫耳',          // 显示名，缺省用 id
  author: 'your name',   // 可选
  height: 2.06,          // 必填：脚到"名字牌挂多高"的米数
  build({ tint }) {      // 必填：返回一个 Group
    return group;
  },
  // update 不是对象字段，而是挂在返回的 group.userData.animate 上，见下
};
```

### `id`

- 只允许 `a-z 0-9 _ -`，长度 1–32。
- **这个字符串会经服务器转发**，所以它必须是一条普通标识符——服务器用 `/^[a-z0-9_-]{1,32}$/` 校验，不合规的直接丢弃。
- 全局唯一。重名会覆盖先前注册的那个。

### `height`

单位是米，从**脚底**量到**名字牌该挂的位置**，通常是头顶再高一点点。

它不等于模型最高点：猫娘的耳朵尖到 1.98 m，但 `height` 写 2.06，因为名字牌要挂在头发上方而不是耳朵上。实测偏差控制在 0.25 m 以内比较自然（`npm run skintest` 会检查）。

### `build({ tint })`

- 每有一个别的玩家穿这套皮肤就调用一次，返回一个 `Group`。
- **脚必须在 `y = 0`**，模型朝 **+Z**（面向镜头 / 前进方向）。
- 返回的东西由皮肤自己完全拥有：玩家离开时 `RemotePlayers` 会遍历 `group`，对每个 mesh 的 `geometry` 和 `material` 调 `dispose()`。所以**不要跨皮肤共享材质**，也不要在返回的 group 之外创建任何东西。
- `tint` 是一个 `THREE.Color`（按连接 id 分配），用来让穿同一套皮肤的人彼此有区别。可以忽略。

### 动画（可选）

在返回的 group 上挂一个函数：

```js
group.userData.animate = (dt, elapsed) => {
  tail.rotation.z = Math.sin(elapsed * 1.3) * 0.12;
};
```

- 每帧调用一次，只在**这个人物可见时**调用（车里时不会）。
- `dt` 是秒，`elapsed` 是累计秒数。
- 这个钩子是可选的，没有就完全静止——绝大多数皮肤不需要它。

---

## 二、从零写一个

1. 复制 [`example.js`](src/world/skins/example.js) 到 `src/world/skins/你的皮肤.js`。
2. 改 `id` 和 `name`。
3. 在 `build()` 里堆图元，脚放 `y = 0`。
4. 量一下最高点，把 `height` 设成它再加 0.08 左右。
5. 在 [`index.js`](src/world/skins/index.js) 末尾注册：

```js
import { mySkin } from './my-skin.js';
registerSkin(mySkin);
```

6. 跑 `npm run skintest`，它会检查：脚是否在地面、`height` 是否对得上、三角形数是否失控、未知 id 是否回退。
7. 用 `?skin=你的id` 打开页面看效果，**按 `P` 放一个自己皮肤的人偶**在面前慢慢转（单人也能看，见下）。

> **不接入服务器也能做**：客户端用 `?skin=` 参数决定自己穿什么（`src/main.js` 里的 `MY_SKIN`）。皮肤本身不需要服务器知道——服务器只转 id。

---

## 三、单人也看得到自己

第一人称视角里没有自己的身体，而皮肤只画在**别人**身上——所以独自在线时原本看不到自己穿了什么。

按 **`P`**（触屏：右侧中间的 **`衣`** 按钮）会在你面前 3.2 m 处放一个人偶：穿你当前皮肤、站在真实地面上、慢慢自转，方便绕着看。再按一次收起。它只是场景里的一个普通 Group，不参与碰撞、不同步、不发给任何人。

实现见 [`src/world/skinPreview.js`](src/world/skinPreview.js)：`createSkinPreview()` 负责构建与摆位，`disposeSkinPreview()` 会精确释放它创建的那些几何体与材质。

## 四、建议

**保持低多边形。** 这个世界的麦子是每块瓦片四万根麦秆，人物只占画面很小一块。参考量级：

| 皮肤 | 网格数 | 三角形 |
| --- | --- | --- |
| walker | 6 | 140 |
| catgirl | 34 | 506 |
| example | 3 | 76 |

**用 `flatShading: true`。** 低多边形配平面着色才读得出体积；平滑着色会显得脏。

**单色材质、少量明暗。** 肤色、发色、衣服三个主色，再加一两个深色（袜子、鞋）就够了。颜色用十六进制常量放在文件顶部，方便调。

**朝向 +Z，脚在 0。** 这两条错了，人物会飘在半空或者背对你走路。

**别开 `receiveShadow` 之外的花活。** 人物是 `castShadow = true`、`receiveShadow = true`，维持这样就行；不要给皮肤加自发光或后处理。

**对称用循环。** `for (const side of [-1, 1])` 比手写两遍不容易出错，猫娘的腿、手臂、耳朵、眼睛都是这么写的。

---

## 五、网络上的皮肤

- 客户端在 `join` 和每秒 8 次的 `pos` 里带一个 `skin` 字段。
- 服务器**不认识任何皮肤**，只做三件事：校验格式、记住每个人的 id、在名单里转发。
- 收到一个本客户端没有的 id 时，**回退到默认的 `walker`**，所以永远不会出现隐形人。
- 非法 id（超长、含空格、含分号……）会被丢弃，客户端保留上一次的皮肤，而不是被重置。

协议细节见 [`README.md`](README.md) 的「多人」一节。

---

## 六、调试

```bash
npm run skintest          # 每个皮肤都能建出来、脚在地面、高度对得上
node scripts/skintest.mjs # 同上，外加服务器转发与非法 id 的检查
```

如果皮肤让页面白屏，通常是三个原因：`build()` 抛异常、返回的不是 `Group`、或者在 `build()` 里引用了还没定义的模块级变量（皮肤是在玩家出现时才构建的，不是加载时）。
