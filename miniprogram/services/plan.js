// 菜篮（点了哪些菜、各几份；在菜单页底部看、加减）、点菜单和买菜清单的勾选：这本小本本里的人共用，存在 plans 集合里这本的 current 那条。
//   items     { 菜品id: 份数 }
//   checked   { 清单项key: 已买用量或 true }  true 也用来识别旧版和自加项
//   extras    { key: { name, createdAt } }   自己加的要买的东西（比如：牛奶）
//   order     下了单的点菜单（没下单时没有这个字段），格式见 utils/order.js 的 normalizeOrder
// 加一份用 inc、去掉用 remove，几个人同时点不同的菜不会互相覆盖。
// 点菜单的编号按「开过饭的」数：下一单 = 这本里开过饭的最大编号 + 1，撤单不占号（见 placeOrder）。
// 下单、改点菜单和开饭等云端确认。普通加菜和勾清单先在本地更新。
const { createSharedDoc } = require("./shared-doc");
const api = require("./api");
const book = require("./book");
const store = require("./store");
const pantry = require("./pantry");
const { newId } = require("../utils/id");
const { normalizeOrder } = require("../utils/order");
const { buildShoppingList } = require("../utils/shopping");

const clone = (data) => JSON.parse(JSON.stringify(data));

function normalize(doc) {
  const p = { items: {}, checked: {}, extras: {}, shoppingOverrides: {}, order: null };
  const items = (doc && doc.items) || {};
  Object.keys(items).forEach((id) => {
    const n = parseInt(items[id], 10);
    if (n > 0) p.items[id] = n;
  });
  const checked = (doc && doc.checked) || {};
  Object.keys(checked).forEach((key) => {
    if (checked[key]) p.checked[key] = checked[key];
  });
  const overrides = (doc && doc.shoppingOverrides) || {};
  Object.keys(overrides).forEach((key) => {
    if (overrides[key]) p.shoppingOverrides[key] = true;
  });
  const extras = (doc && doc.extras) || {};
  Object.keys(extras).forEach((key) => {
    const e = extras[key];
    if (e && e.name) p.extras[key] = { name: String(e.name), createdAt: Number(e.createdAt) || 0 };
  });
  p.order = normalizeOrder(doc && doc.order);
  return p;
}

const doc = createSharedDoc({
  id: "current",
  cacheKey: "plan_cache",
  label: "菜篮",
  normalize,
  onChange: (value) => updateBadge(value),
});

// ---------- 菜篮 ----------

function getBasket() {
  return clone(doc.current().items);
}

function getCount(basket) {
  return Object.keys(basket).reduce((sum, id) => sum + basket[id], 0);
}

// 加一份，返回新的菜篮
function add(id) {
  doc.write(
    (p) => {
      p.items[id] = (p.items[id] || 0) + 1;
    },
    (_) => ({ [`items.${id}`]: _.inc(1) })
  );
  return getBasket();
}

// 菜篮里的菜都拿掉了，点菜单也就没了
function emptiesBasket(ids) {
  const p = doc.current();
  return !!p.order && Object.keys(p.items).every((id) => ids.indexOf(id) >= 0);
}

// 减一份，减到 0 就去掉
function remove(id) {
  const left = (doc.current().items[id] || 0) - 1;
  const dropOrder = left <= 0 && emptiesBasket([id]);
  doc.change(
    (p) => {
      if (left > 0) p.items[id] = left;
      else delete p.items[id];
      if (dropOrder) p.order = null;
    },
    (bookId) => api.call("editBasket", { bookId, operation: "removeOne", ids: [id] })
  );
  return getBasket();
}

// 一次加好几道：{ 菜品id: 份数 }（「再来一单」）
function addMany(counts) {
  const ids = Object.keys(counts).filter((id) => counts[id] > 0);
  if (!ids.length) return getBasket();
  doc.write(
    (p) => {
      ids.forEach((id) => {
        p.items[id] = (p.items[id] || 0) + counts[id];
      });
    },
    (_) => {
      const data = {};
      ids.forEach((id) => {
        data[`items.${id}`] = _.inc(counts[id]);
      });
      return data;
    }
  );
  return getBasket();
}

// 菜被删掉了，或者做完打卡了，从菜篮里整个拿掉
function drop(id) {
  return dropMany([id]);
}

// 一次拿掉好几道（开饭以后做了的菜）
function dropMany(ids) {
  if (!ids.length) return getBasket();
  const dropOrder = emptiesBasket(ids);
  doc.change(
    (p) => {
      ids.forEach((id) => delete p.items[id]);
      if (dropOrder) p.order = null;
    },
    (bookId) => api.call("editBasket", { bookId, operation: "drop", ids })
  );
  return getBasket();
}

// 清空菜篮、点菜单和买菜清单（这本里大家的都清空）
async function clear(plan = getPlan(), bookId = book.currentId()) {
  await changePlan("editBasket", { operation: "clear", expectedItems: plan.items, orderId: plan.order ? plan.order.id : "" }, bookId);
  return getBasket();
}

// ---------- 点菜单 ----------

// 下了单的点菜单，没下单返回 null
function getOrder() {
  return clone(doc.current().order);
}

async function changePlan(action, params, bookId) {
  await book.ready();
  const target = bookId || book.currentId();
  await doc.flushWrites();
  const version = doc.getVersion();
  const result = await api.call(action, Object.assign({ bookId: target }, params));
  if (result.plan && !doc.accept(result.plan, target, version) && target === book.currentId()) doc.sync().catch(() => {});
  return result;
}

let freshOrderId = "";

async function placeOrder(info, expectedItems = getBasket(), bookId = book.currentId()) {
  const result = await changePlan("placeOrder", { info, expectedItems }, bookId);
  const order = normalizeOrder(result.plan.order);
  if (order && result.created) freshOrderId = order.id;
  return order;
}

function takeFreshOrder(id) {
  const fresh = !!freshOrderId && freshOrderId === id;
  if (fresh) freshOrderId = "";
  return fresh;
}

async function updateOrder(info, order = getOrder(), bookId = book.currentId()) {
  if (!order) throw new Error("这张点菜单已经撤掉了");
  const result = await changePlan("changeOrder", { info, orderId: order.id, revision: order.revision }, bookId);
  return normalizeOrder(result.plan.order);
}

function finishOrder(order, input, expectedItems, acceptChanges, bookId) {
  return changePlan("finishOrder", { orderId: order.id, revision: order.revision, input, expectedItems, acceptChanges }, bookId);
}

async function cancelOrder(order = getOrder(), bookId = book.currentId()) {
  if (!order) return;
  await changePlan("cancelOrder", { orderId: order.id, revision: order.revision }, bookId);
}

function orderStatus(bookId, orderId) {
  return api.call("orderStatus", { bookId, orderId });
}

function restorePlan(backup, bookId) {
  return changePlan("restorePlan", { backup }, bookId);
}

// ---------- 买菜清单 ----------

function getPlan() {
  return clone(doc.current());
}

// 买到了 / 没买到
function toggleChecked(key, value = doc.current().checked[key] ? null : true) {
  doc.write(
    (p) => {
      if (value) p.checked[key] = value;
      else delete p.checked[key];
    },
    (_) => ({ [`checked.${key}`]: value ? _.set(value) : _.remove() })
  );
}

function rememberCheckedAmounts(rows) {
  const checked = doc.current().checked;
  const values = rows.filter((row) => checked[row.key] === true && row.checkValue && row.checkValue !== true);
  if (!values.length) return;
  const amounts = Object.fromEntries(values.map((row) => [row.key, row.checkValue]));
  doc.change(
    (p) => values.forEach((row) => { p.checked[row.key] = row.checkValue; }),
    (bookId) => api.call("rememberShoppingAmounts", { bookId, amounts })
  );
}

function toggleShoppingOverride(key) {
  const on = !doc.current().shoppingOverrides[key];
  doc.write(
    (p) => {
      if (on) p.shoppingOverrides[key] = true;
      else delete p.shoppingOverrides[key];
    },
    (_) => ({ [`shoppingOverrides.${key}`]: on ? true : _.remove() })
  );
}

function addExtra(name) {
  const key = `x${newId()}`;
  const extra = { name, createdAt: Date.now() };
  doc.write(
    (p) => {
      p.extras[key] = extra;
    },
    (_) => ({ [`extras.${key}`]: _.set(extra) })
  );
}

function removeExtra(key) {
  doc.write(
    (p) => {
      delete p.extras[key];
      delete p.checked[key];
    },
    (_) => ({ [`extras.${key}`]: _.remove(), [`checked.${key}`]: _.remove() })
  );
}

// 计算并刷新自定义 TabBar 角标：
// - 点笺（index 1）：下单后显示高级黑棕色「已点」角标
// - 买菜（index 2）：下单后立即显示待买食材数量角标，取消点单或买齐后消失
// - 私厨（index 4）：家庭加入申请红点
function computeTabState(value) {
  const p = value || doc.current();
  const hasOrder = !!(p.order && getCount(p.items) > 0);
  let shoppingBadge = "";
  if (hasOrder) {
    const dishes = store.listDishes();
    const planned = dishes.filter((d) => p.items[d._id]).map((dish) => ({ dish, qty: p.items[dish._id] }));
    const shopping = buildShoppingList(planned, p.checked, p.extras, pantry.getItems(), p.shoppingOverrides);
    const unbought = Math.max(0, shopping.total - shopping.done);
    if (unbought > 0) shoppingBadge = unbought > 99 ? "99+" : String(unbought);
  }
  return {
    orderedBadge: hasOrder,
    shoppingBadge,
    mineDot: book.requestCount() > 0,
  };
}

function syncTabBar(page, selectedIndex, value) {
  const target = page || (typeof getCurrentPages === "function" && getCurrentPages().slice(-1)[0]);
  if (!target || typeof target.getTabBar !== "function") return;
  const bar = target.getTabBar();
  if (!bar) return;
  const next = computeTabState(value);
  if (typeof selectedIndex === "number") next.selected = selectedIndex;
  bar.setData(next);
}

function updateBadge(value) {
  syncTabBar(null, undefined, value);
}

module.exports = {
  getVersion: doc.getVersion,
  sync: doc.sync,
  whenFresh: doc.whenFresh,
  syncIfStale: doc.syncIfStale,
  getBasket,
  getCount,
  takeFreshOrder,
  add,
  addMany,
  remove,
  drop,
  dropMany,
  finishOrder,
  clear,
  getOrder,
  placeOrder,
  updateOrder,
  cancelOrder,
  orderStatus,
  restorePlan,
  getPlan,
  toggleChecked,
  rememberCheckedAmounts,
  toggleShoppingOverride,
  addExtra,
  removeExtra,
  syncTabBar,
  updateBadge: () => updateBadge(),
};
